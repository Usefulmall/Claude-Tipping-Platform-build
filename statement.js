// Matches incoming PayShap payments on a bank statement to TipMe workers.
//
// Safety rules:
//  - a payment only counts if a worker's cellphone number appears in the line;
//  - the amount must be a whole number of R20 months, from 1 to 12;
//  - every payment is counted once only (a fingerprint is stored), so the same
//    statement, or an overlapping one, can be uploaded again without harm;
//  - anything unclear is listed for the admin and left alone.
//
// Extending follows src/subscription.ts: a worker's new date starts from the
// later of "now" and their current end date, then adds 30 days per month paid.

import { createHash } from "crypto";
import { activeUntil, PRICE_RAND, PERIOD_DAYS } from "./reminders.js";

export const MAX_MONTHS = 12;
// Half of every paid month goes to whoever captured the worker (employer or marketer).
export const COMMISSION_PER_MONTH = PRICE_RAND / 2;
const DAY_MS = 24 * 60 * 60 * 1000;

// "+27 84 308 8317", "27843088317" and "0843088317" all become "0843088317".
export function normalizePhone(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.startsWith("27") && d.length === 11) d = "0" + d.slice(2);
  else if (d.length === 9) d = "0" + d;
  return d;
}

// Every cellphone-looking number inside a statement description.
export function phonesIn(description) {
  const text = String(description || "");
  const found = new Set();
  const spaced = text.match(/(?:\+?27|0)[\s-]?\d{2}[\s-]?\d{3}[\s-]?\d{4}/g) || [];
  const plain = text.match(/\d{9,11}/g) || [];
  for (const token of [...spaced, ...plain]) found.add(normalizePhone(token));
  return found;
}

// "19/12/2026" or "2026-12-19" -> "2026-12-19". Anything else -> "".
export function parseStatementDate(raw) {
  const s = String(raw || "").trim();
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
}

export function extendUntil(currentEnd, months, now = new Date()) {
  const base = Math.max(now.getTime(), currentEnd.getTime());
  return new Date(base + months * PERIOD_DAYS * DAY_MS);
}

function isIncomingPayShap(row) {
  return /PAYSHAP/i.test(row.description) && Number(row.amount) > 0;
}

// One fingerprint per payment line. Two identical lines on the same day get
// different numbers (#1, #2), so two genuine identical payments both count.
export function fingerprints(rows) {
  const seen = new Map();
  return rows.map((row) => {
    const base = `${row.date}|${String(row.description).trim().toUpperCase()}|${Number(row.amount).toFixed(2)}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return createHash("sha1").update(`${base}|#${n}`).digest("hex");
  });
}

// Works out what would happen to every incoming PayShap line.
//   rows:        [{ date, description, amount }]
//   workers:     [{ id, name, phone, createdAt, paidUntil }]
//   appliedKeys: Set of fingerprints already counted
// Returns one result per incoming PayShap line, oldest first.
export function analyseStatement(rows, workers, appliedKeys = new Set(), now = new Date()) {
  const clean = rows
    .map((r) => ({ date: parseStatementDate(r.date), description: String(r.description || "").slice(0, 300), amount: Number(r.amount) }))
    .filter((r) => r.date && Number.isFinite(r.amount) && isIncomingPayShap(r));

  // Oldest first, but keep the statement's own order for lines on the same day.
  const keyed = clean.map((r, i) => ({ r, i }));
  const keys = fingerprints(clean);
  keyed.forEach((k) => (k.key = keys[k.i]));
  keyed.sort((a, b) => (a.r.date === b.r.date ? a.i - b.i : a.r.date < b.r.date ? -1 : 1));

  const byPhone = new Map();
  for (const w of workers) {
    const p = normalizePhone(w.phone);
    if (!p) continue;
    if (!byPhone.has(p)) byPhone.set(p, []);
    byPhone.get(p).push(w);
  }
  const runningEnd = new Map(); // worker id -> end date after earlier lines in this upload

  return keyed.map(({ r, key }) => {
    const base = { key, date: r.date, description: r.description, amount: r.amount };
    if (appliedKeys.has(key)) return { ...base, status: "already_applied", reason: "Already counted earlier" };

    const matched = new Map();
    for (const p of phonesIn(r.description)) for (const w of byPhone.get(p) || []) matched.set(w.id, w);
    if (matched.size === 0) return { ...base, status: "unmatched", reason: "No registered worker's cellphone number in this line" };
    if (matched.size > 1) return { ...base, status: "review", reason: "More than one worker's number in this line" };

    const worker = [...matched.values()][0];
    const months = r.amount / PRICE_RAND;
    if (!Number.isInteger(months) || months < 1 || months > MAX_MONTHS) {
      return { ...base, status: "review", workerId: worker.id, workerName: worker.name,
        reason: `R${r.amount.toFixed(2)} is not a whole number of R${PRICE_RAND} months (1 to ${MAX_MONTHS})` };
    }
    const current = runningEnd.get(worker.id) || activeUntil(worker);
    const newUntil = extendUntil(current, months, now);
    runningEnd.set(worker.id, newUntil);
    return { ...base, status: "will_extend", workerId: worker.id, workerName: worker.name, months,
      currentUntil: current.toISOString(), alreadyActive: current.getTime() > now.getTime(), newUntil: newUntil.toISOString() };
  });
}


// Who earns commission for this worker: the employer or marketer who captured
// them. Workers who registered on their own ("self") earn nobody commission.
// "read" fetches one document: (ref) => tx.get(ref) inside a transaction,
// or (ref) => ref.get() outside one.
async function findReferrer(read, db, worker) {
  const id = worker && worker.employerId;
  if (!id || id === "self") return null;
  const snap = await read(db.collection("users").doc(id));
  if (!snap.exists) return null;
  const user = snap.data();
  return user.role === "employer" || user.role === "marketer" ? { id, name: user.name || "" } : null;
}

// Reads the workers, works out every line, and (when apply is true) extends the
// matched workers and stores a fingerprint for each counted payment.
// "db" is the Firestore admin database (or a stand-in for testing).
export async function processStatement(db, rows, apply = false, now = new Date()) {
  const workers = (await db.collection("workers").get()).docs.map((d) => d.data());

  // Which of these payments were counted before?
  const first = analyseStatement(rows, workers, new Set(), now);
  const snaps = first.length ? await db.getAll(...first.map((r) => db.collection("payments").doc(r.key))) : [];
  const counted = new Set(snaps.filter((s) => s.exists).map((s) => s.id));
  const results = analyseStatement(rows, workers, counted, now);

  // Show who would earn commission on each payment (the preview and the result).
  const workerById = new Map(workers.map((w) => [w.id, w]));
  for (const r of results) {
    if (r.status !== "will_extend") continue;
    const referrer = await findReferrer((ref) => ref.get(), db, workerById.get(r.workerId));
    if (referrer) Object.assign(r, { referrerName: referrer.name, commission: r.months * COMMISSION_PER_MONTH });
  }

  if (apply) {
    for (const r of results) {
      if (r.status !== "will_extend") continue;
      const outcome = await db.runTransaction(async (tx) => {
        const payRef = db.collection("payments").doc(r.key);
        const workerRef = db.collection("workers").doc(r.workerId);
        const [pay, workerSnap] = await Promise.all([tx.get(payRef), tx.get(workerRef)]);
        if (pay.exists) return { status: "already_applied" };
        if (!workerSnap.exists) return { status: "review", reason: "Worker no longer exists" };
        // All reads first (Firestore requires it), then the writes.
        const referrer = await findReferrer((ref) => tx.get(ref), db, workerSnap.data());
        const newUntil = extendUntil(activeUntil(workerSnap.data()), r.months, now).toISOString();
        tx.update(workerRef, { paidUntil: newUntil });
        let commission;
        if (referrer) {
          // One commission record per payment: it reuses the payment's fingerprint
          // as its id, so a payment can never earn commission twice.
          commission = r.months * COMMISSION_PER_MONTH;
          tx.set(db.collection("commissions").doc(r.key), {
            paymentKey: r.key, paymentDate: r.date,
            referrerId: referrer.id, referrerName: referrer.name,
            workerId: r.workerId, workerName: r.workerName,
            months: r.months, amount: commission,
            createdAt: now.toISOString(), paidAt: null, payoutBatch: null,
          });
        }
        tx.set(payRef, {
          date: r.date, description: r.description, amount: r.amount,
          workerId: r.workerId, workerName: r.workerName, months: r.months,
          newUntil, appliedAt: now.toISOString(),
        });
        return referrer
          ? { status: "applied", newUntil, referrerName: referrer.name, commission }
          : { status: "applied", newUntil };
      });
      Object.assign(r, outcome);
    }
  }

  const count = (status) => results.filter((r) => r.status === status).length;
  const summary = {
    willExtend: count("will_extend"), applied: count("applied"), alreadyApplied: count("already_applied"),
    unmatched: count("unmatched"), review: count("review"),
  };
  return { results, summary };
}
