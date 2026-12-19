// Referral commission: half of every paid R20 month goes to whoever captured
// the worker (an employer or a marketer). Each payment that extends a worker
// creates one record in the "commissions" collection (see statement.js).
// Records start unpaid (paidAt: null). Once a month the admin pays everyone who
// has reached the minimum, then marks those records as paid here.
//
// The "commissions" collection is private to the server: the website's own
// database rules give nobody access, so people can only see their own
// figures through the endpoints in server.js.

import { randomUUID } from "crypto";

export const MIN_PAYOUT = 50; // rand; smaller balances roll over to the next month

// Same bank-suffix fixes as src/banks.ts (keep identical).
const CORRECTIONS = { discovery: "discoverybank", tymebank: "tyme" };

function cleanPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("27")) return "0" + digits.slice(2);
  return digits;
}

// "0821234567@standardbank", or "" when the person has not saved payout details.
export function payoutShapId(user) {
  const number = cleanPhone(user && user.payoutPhone);
  const bank = user && user.payoutBank ? CORRECTIONS[user.payoutBank] || user.payoutBank : "";
  return number.length >= 9 && bank ? `${number}@${bank}` : "";
}

const round2 = (n) => Math.round(n * 100) / 100;

// Groups unpaid commission records by person.
//   unpaid: [{ referrerId, amount, ... }]
//   users:  Map of uid -> the person's account record
// Returns one entry per person, largest balance first.
export function summarise(unpaid, users) {
  const byPerson = new Map();
  for (const c of unpaid) {
    const row = byPerson.get(c.referrerId) || { referrerId: c.referrerId, amount: 0, count: 0, fallbackName: c.referrerName || "" };
    row.amount = round2(row.amount + Number(c.amount));
    row.count += 1;
    byPerson.set(c.referrerId, row);
  }
  return [...byPerson.values()]
    .map((row) => {
      const user = users.get(row.referrerId);
      const shapId = payoutShapId(user);
      let reason = "";
      if (!shapId) reason = "No payout details saved yet";
      else if (row.amount < MIN_PAYOUT) reason = `Below R${MIN_PAYOUT}, rolls over to next month`;
      return {
        referrerId: row.referrerId,
        name: (user && user.name) || row.fallbackName,
        shapId,
        amount: row.amount,
        count: row.count,
        payable: reason === "",
        reason,
      };
    })
    .sort((a, b) => b.amount - a.amount);
}

export async function loadUnpaid(db) {
  const snap = await db.collection("commissions").where("paidAt", "==", null).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function loadUsers(db, ids) {
  const unique = [...new Set(ids)];
  const snaps = unique.length ? await db.getAll(...unique.map((id) => db.collection("users").doc(id))) : [];
  return new Map(snaps.filter((s) => s.exists).map((s) => [s.id, s.data()]));
}

// What the admin sees on the Commissions tab.
export async function payoutOverview(db) {
  const unpaid = await loadUnpaid(db);
  const users = await loadUsers(db, unpaid.map((c) => c.referrerId));
  const people = summarise(unpaid, users);
  return {
    minPayout: MIN_PAYOUT,
    people,
    payableTotal: round2(people.filter((p) => p.payable).reduce((sum, p) => sum + p.amount, 0)),
  };
}

// Marks commission as paid for the people the admin has just paid.
//   payouts: [{ referrerId, amount }]  - the amounts shown to the admin.
// Safety: a person is only marked paid if their unpaid balance is still EXACTLY
// the amount the admin saw (so commission that arrived in between is not
// marked paid by mistake) and they still qualify for payout.
export async function markPaid(db, payouts, now = new Date()) {
  const batchId = `payout-${now.toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
  const unpaid = await loadUnpaid(db);
  const users = await loadUsers(db, unpaid.map((c) => c.referrerId));
  const overview = new Map(summarise(unpaid, users).map((p) => [p.referrerId, p]));

  const done = [];
  const skipped = [];
  for (const { referrerId, amount } of payouts) {
    const person = overview.get(referrerId);
    if (!person) { skipped.push({ referrerId, reason: "Nothing unpaid for this person" }); continue; }
    if (!person.payable) { skipped.push({ referrerId, name: person.name, reason: person.reason }); continue; }
    if (round2(Number(amount)) !== person.amount) {
      skipped.push({ referrerId, name: person.name, reason: `Balance is now R${person.amount.toFixed(2)}, not R${Number(amount).toFixed(2)}. Reload and try again.` });
      continue;
    }
    const records = unpaid.filter((c) => c.referrerId === referrerId);
    for (let i = 0; i < records.length; i += 400) {
      const batch = db.batch();
      for (const c of records.slice(i, i + 400)) {
        batch.update(db.collection("commissions").doc(c.id), { paidAt: now.toISOString(), payoutBatch: batchId });
      }
      await batch.commit();
    }
    done.push({ referrerId, name: person.name, amount: person.amount });
  }
  return { batchId, done, skipped };
}

// A person's own figures (employer or marketer).
export async function personalSummary(db, uid, now = new Date()) {
  const snap = await db.collection("commissions").where("referrerId", "==", uid).get();
  const all = snap.docs.map((d) => d.data()).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const sum = (rows) => round2(rows.reduce((t, c) => t + Number(c.amount), 0));

  // Commission earned per calendar month (South African time), last 6 months.
  const monthKey = (d) => d.toISOString().slice(0, 7);
  const earned = new Map();
  for (const c of all) {
    const k = monthKey(new Date(new Date(c.createdAt).getTime() + 2 * 60 * 60 * 1000));
    earned.set(k, round2((earned.get(k) || 0) + Number(c.amount)));
  }
  const sast = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const k = monthKey(new Date(Date.UTC(sast.getUTCFullYear(), sast.getUTCMonth() - i, 1)));
    months.push({ month: k, amount: earned.get(k) || 0 });
  }

  return {
    minPayout: MIN_PAYOUT,
    months,
    thisMonth: months[months.length - 1].amount,
    unpaid: sum(all.filter((c) => !c.paidAt)),
    paid: sum(all.filter((c) => c.paidAt)),
    recent: all.slice(0, 30).map((c) => ({
      workerName: c.workerName, months: c.months, amount: c.amount,
      paymentDate: c.paymentDate, paidAt: c.paidAt || null,
    })),
  };
}
