import { useEffect, useState } from "react";
import { doc, updateDoc } from "firebase/firestore";
import { auth, db } from "../firebase";
import { AppUser } from "../types";
import { cleanPhone, fullShapId } from "../banks";
import BankSelect from "./BankSelect";
import { formatDate } from "../subscription";

interface Summary {
  minPayout: number;
  unpaid: number;
  paid: number;
  recent: { workerName: string; months: number; amount: number; paymentDate: string; paidAt: string | null }[];
}

// For employers and marketers: their referral link, their commission, and where
// TipMe should pay it. Half of every paid R20 month of the people they captured
// is theirs, for as long as those people keep renewing.
export default function ReferrerEarnings({ user }: { user: AppUser }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loadError, setLoadError] = useState("");
  const [phone, setPhone] = useState(user.payoutPhone || "");
  const [bank, setBank] = useState(user.payoutBank || "");
  const [saved, setSaved] = useState(!!(user.payoutPhone && user.payoutBank));
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState("");
  const [copied, setCopied] = useState(false);

  const link = `${window.location.origin}/?ref=${user.uid}`;
  const whatsapp = `https://wa.me/?text=${encodeURIComponent(
    `Receive tips straight into your own bank account with a QR code. Register on TipMe here (first month free): ${link}`
  )}`;

  useEffect(() => {
    (async () => {
      try {
        const token = await auth.currentUser?.getIdToken();
        const res = await fetch("/api/my-commissions", { headers: { Authorization: `Bearer ${token}` } });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || "Could not load your earnings.");
        setSummary(data);
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : "Could not load your earnings.");
      }
    })();
  }, []);

  async function savePayout() {
    setSaveMsg("");
    const number = cleanPhone(phone);
    if (!/^0\d{9}$/.test(number)) { setSaveMsg("Please enter a valid 10-digit cellphone number, for example 082 123 4567."); return; }
    if (!bank) { setSaveMsg("Please choose the bank your number is registered with."); return; }
    setSaving(true);
    try {
      await updateDoc(doc(db, "users", user.uid), { payoutPhone: number, payoutBank: bank });
      setPhone(number);
      setSaved(true);
      setSaveMsg("Saved.");
    } catch (e) {
      setSaveMsg(e instanceof Error ? e.message : "Could not save. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function copyLink() {
    try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* the link is also shown on screen */ }
  }

  const field = "w-full border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-green-400";

  return (
    <div className="space-y-4 max-w-md pb-8">
      {!saved && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-sm text-amber-800">
          <p className="font-semibold">Add your payout details below</p>
          <p className="text-xs mt-1">Your commission is earned from now on, but TipMe can only pay it once we have your PayShap ShapID.</p>
        </div>
      )}

      <div className="bg-white border border-gray-100 rounded-xl p-4">
        <p className="font-semibold text-sm text-gray-900">Your commission</p>
        <p className="text-xs text-gray-500 mb-3">
          You earn R10 of every R20 monthly subscription paid by the people you sign up, for as long as they keep renewing.
          Paid monthly once your balance reaches R{summary?.minPayout ?? 50}.
        </p>
        {loadError && <p className="text-xs text-red-600">{loadError}</p>}
        {!summary && !loadError && <p className="text-xs text-gray-400">Loading…</p>}
        {summary && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-green-50 rounded-lg p-3">
                <p className="text-xs text-gray-500">Waiting to be paid</p>
                <p className="text-xl font-bold text-green-700">R{summary.unpaid.toFixed(2)}</p>
              </div>
              <div className="bg-gray-50 rounded-lg p-3">
                <p className="text-xs text-gray-500">Paid to you so far</p>
                <p className="text-xl font-bold text-gray-700">R{summary.paid.toFixed(2)}</p>
              </div>
            </div>
            {summary.recent.length > 0 ? (
              <div className="mt-3 divide-y divide-gray-100">
                {summary.recent.map((c, i) => (
                  <div key={i} className="py-2 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-medium text-gray-800">{c.workerName}</p>
                      <p className="text-gray-400">{c.months} month{c.months === 1 ? "" : "s"} · {formatDate(new Date(c.paymentDate))}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-semibold text-gray-800">R{c.amount.toFixed(2)}</p>
                      <p className={c.paidAt ? "text-gray-400" : "text-amber-600"}>{c.paidAt ? "paid" : "unpaid"}</p>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-gray-400 mt-3">No commission yet. It starts after someone you signed up pays their first R20 (their first month is free).</p>
            )}
          </>
        )}
      </div>

      <div className="bg-white border border-gray-100 rounded-xl p-4 space-y-2">
        <p className="font-semibold text-sm text-gray-900">Your sign-up link</p>
        <p className="text-xs text-gray-500">
          People who register through this link are linked to you. Workers you add yourself are linked to you too.
        </p>
        <p className="text-xs font-mono break-all bg-gray-50 rounded-lg p-2 text-gray-700">{link}</p>
        <div className="flex gap-2">
          <button onClick={copyLink} className="text-xs font-semibold border border-green-300 text-green-700 px-3 py-1.5 rounded-lg hover:bg-green-50">
            {copied ? "Copied!" : "Copy link"}
          </button>
          <a href={whatsapp} target="_blank" rel="noreferrer" className="text-xs font-semibold bg-green-500 hover:bg-green-600 text-white px-3 py-1.5 rounded-lg">
            Share on WhatsApp
          </a>
        </div>
      </div>

      <div className="bg-white border border-gray-100 rounded-xl p-4 space-y-3">
        <p className="font-semibold text-sm text-gray-900">Where to pay your commission</p>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Cellphone number (your ShapID)</label>
          <input type="tel" value={phone} onChange={(e) => { setPhone(e.target.value); setSaved(false); }} className={field} placeholder="082 123 4567" />
        </div>
        <BankSelect value={bank} onChange={(b) => { setBank(b); setSaved(false); }} phone={phone} audience="payout" />
        {saved && phone && bank && (
          <p className="text-xs text-gray-600">We will pay: <span className="font-mono font-semibold">{fullShapId(phone, bank)}</span></p>
        )}
        {saveMsg && <p className={`text-xs ${saveMsg === "Saved." ? "text-green-700" : "text-red-600"}`}>{saveMsg}</p>}
        <button onClick={savePayout} disabled={saving} className="w-full bg-green-500 hover:bg-green-600 disabled:opacity-50 text-white font-bold py-2.5 rounded-xl transition">
          {saving ? "Saving…" : "Save payout details"}
        </button>
      </div>
    </div>
  );
}
