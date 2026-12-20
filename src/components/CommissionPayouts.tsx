import { useEffect, useState } from "react";
import { auth } from "../firebase";

interface Person {
  referrerId: string;
  name: string;
  shapId: string;
  amount: number;
  count: number;
  payable: boolean;
  reason: string;
}
interface Overview { minPayout: number; people: Person[]; payableTotal: number; }

async function callServer(path: string, init?: RequestInit) {
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch(path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || "The server could not do that.");
  return data;
}

// Quotes a value for CSV.
const q = (v: string) => `"${v.replace(/"/g, '""')}"`;

// The monthly payout routine for the admin:
//  1. look at who has reached the minimum;
//  2. download the list and pay each person by PayShap from Business Online;
//  3. come back and mark those people as paid.
export default function CommissionPayouts() {
  const [data, setData] = useState<Overview | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [downloaded, setDownloaded] = useState(false);

  async function load() {
    setBusy(true);
    try {
      setData(await callServer("/api/commissions"));
      setDownloaded(false);
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Could not load commissions.");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { load(); }, []);

  const payable = data?.people.filter((p) => p.payable) ?? [];
  const waiting = data?.people.filter((p) => !p.payable) ?? [];

  function downloadCsv() {
    const month = new Date().toLocaleDateString("en-ZA", { month: "long", year: "numeric" });
    const lines = ["Beneficiary name,ShapID,Amount,Reference"];
    for (const p of payable) lines.push([q(p.name), q(p.shapId), p.amount.toFixed(2), q(`TipMe commission ${month}`)].join(","));
    const blob = new Blob([lines.join("\r\n") + "\r\n"], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `TipMe commission payouts ${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    setDownloaded(true);
  }

  async function markPaid() {
    if (!confirm(`Only do this AFTER the payments have gone out.\n\nMark ${payable.length} person(s) as paid (R${data?.payableTotal.toFixed(2)} in total)?`)) return;
    setBusy(true); setNote("");
    try {
      const result = await callServer("/api/commissions/paid", {
        method: "POST",
        body: JSON.stringify({ payouts: payable.map((p) => ({ referrerId: p.referrerId, amount: p.amount })) }),
      });
      const skipped = result.skipped.length
        ? ` Not marked: ${result.skipped.map((s: any) => `${s.name || s.referrerId} (${s.reason})`).join("; ")}`
        : "";
      setNote(`Marked ${result.done.length} person(s) as paid.${skipped}`);
      await load();
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Could not mark as paid.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-4 space-y-3 pb-8">
      <div className="bg-white border border-gray-100 rounded-xl p-4 space-y-2">
        <p className="font-semibold text-sm text-gray-900">Monthly commission payout</p>
        <p className="text-xs text-gray-500">
          Commission is added automatically when you apply a bank statement. Once a month: download the list, pay each
          person by PayShap from Business Online, then press "Mark as paid". People below R{data?.minPayout ?? 50} (or without
          payout details) roll over to the next month.
        </p>
        {data && (
          <p className="text-sm text-gray-800">
            Ready to pay: <span className="font-bold text-green-700">R{data.payableTotal.toFixed(2)}</span> to {payable.length} person{payable.length === 1 ? "" : "s"}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button onClick={downloadCsv} disabled={busy || payable.length === 0}
            className="text-xs font-semibold border border-green-300 text-green-700 px-3 py-1.5 rounded-lg hover:bg-green-50 disabled:opacity-40">
            1. Download payment list (CSV)
          </button>
          <button onClick={markPaid} disabled={busy || payable.length === 0 || !downloaded}
            className="text-xs font-semibold bg-green-500 hover:bg-green-600 text-white px-3 py-1.5 rounded-lg disabled:opacity-40">
            2. I have paid them: mark as paid
          </button>
          <button onClick={load} disabled={busy} className="text-xs text-gray-500 underline">Reload</button>
        </div>
        {note && <p className="text-xs text-gray-700">{note}</p>}
      </div>

      {payable.map((p) => (
        <div key={p.referrerId} className="bg-white border border-gray-100 rounded-xl p-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-gray-800">{p.name || "(no name)"}</p>
            <p className="text-xs font-mono text-gray-500 break-all">{p.shapId}</p>
            <p className="text-xs text-gray-400">{p.count} payment{p.count === 1 ? "" : "s"}</p>
          </div>
          <p className="font-bold text-green-700">R{p.amount.toFixed(2)}</p>
        </div>
      ))}

      {waiting.length > 0 && <p className="text-xs font-semibold text-gray-500 pt-2">Not payable yet</p>}
      {waiting.map((p) => (
        <div key={p.referrerId} className="bg-white border border-gray-100 rounded-xl p-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-gray-800">{p.name || "(no name)"}</p>
            <p className="text-xs text-amber-700">{p.reason}</p>
          </div>
          <p className="font-semibold text-gray-600">R{p.amount.toFixed(2)}</p>
        </div>
      ))}

      {data && data.people.length === 0 && (
        <div className="text-center py-10 text-gray-400">
          <p className="text-4xl mb-2">💰</p>
          <p>No unpaid commission yet.</p>
        </div>
      )}
    </div>
  );
}
