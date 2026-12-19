import { useEffect, useState } from "react";
import { AppUser, Worker } from "../types";
import { activeUntil, formatDate, inFreeMonth, isActive, paymentReference, SUBSCRIPTION_SHAPID } from "../subscription";
import { CommissionSummary, fetchCommissionSummary } from "../commissionApi";

const DAY_MS = 24 * 60 * 60 * 1000;
const SOON_DAYS = 7;

// "0821234567" -> "27821234567" for a WhatsApp link.
function whatsappNumber(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.startsWith("0") ? "27" + digits.slice(1) : digits;
}

function monthLabel(key: string): string {
  return new Date(`${key}-15T12:00:00Z`).toLocaleDateString("en-ZA", { month: "short" });
}

// The home page for employers and marketers: how many people they have signed
// up, who is paying, who needs a reminder, and what they have earned.
export default function ReferrerOverview({ user, workers, onOpen }: {
  user: AppUser;
  workers: Worker[];
  onOpen: (tab: "workers" | "add" | "earnings") => void;
}) {
  const [summary, setSummary] = useState<CommissionSummary | null>(null);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    fetchCommissionSummary()
      .then(setSummary)
      .catch((e) => setLoadError(e instanceof Error ? e.message : "Could not load your earnings."));
  }, []);

  const now = new Date();
  const paying = workers.filter((w) => isActive(w, now) && !inFreeMonth(w, now));
  const free = workers.filter((w) => inFreeMonth(w, now));
  const lapsed = workers.filter((w) => !isActive(w, now));
  // Reminders worth sending: QR code already off, or switching off within a week.
  const needReminder = workers
    .filter((w) => !isActive(w, now) || activeUntil(w).getTime() - now.getTime() <= SOON_DAYS * DAY_MS)
    .sort((a, b) => activeUntil(a).getTime() - activeUntil(b).getTime());

  const monthlyPotential = paying.length * 10;
  const maxBar = Math.max(10, ...(summary?.months.map((m) => m.amount) ?? [0]));
  const toGo = summary ? Math.max(0, summary.minPayout - summary.unpaid) : 0;
  const progress = summary ? Math.min(100, Math.round((summary.unpaid / summary.minPayout) * 100)) : 0;

  function reminderLink(w: Worker): string {
    const until = activeUntil(w);
    const when = isActive(w, now) ? `will switch off on ${formatDate(until)}` : `switched off on ${formatDate(until)}`;
    const text = `Hi ${w.name.split(" ")[0]}, your TipMe QR code ${when}. To keep receiving tips, please pay R20 by PayShap to ${SUBSCRIPTION_SHAPID} with reference ${paymentReference(w)}.`;
    return `https://wa.me/${whatsappNumber(w.phone)}?text=${encodeURIComponent(text)}`;
  }

  return (
    <div className="space-y-4 max-w-md pb-8">
      <p className="text-sm text-gray-600">Hello {user.name.split(" ")[0]}. Here is how your people are doing.</p>

      <div className="grid grid-cols-2 gap-3">
        <div className="bg-white border border-gray-100 rounded-xl p-3">
          <p className="text-xs text-gray-500">Signed up by you</p>
          <p className="text-2xl font-bold text-blue-600">{workers.length}</p>
        </div>
        <div className="bg-white border border-gray-100 rounded-xl p-3">
          <p className="text-xs text-gray-500">Paying members</p>
          <p className="text-2xl font-bold text-green-600">{paying.length}</p>
          <p className="text-xs text-gray-400">about R{monthlyPotential} a month for you</p>
        </div>
        <div className="bg-white border border-gray-100 rounded-xl p-3">
          <p className="text-xs text-gray-500">In free first month</p>
          <p className="text-2xl font-bold text-gray-700">{free.length}</p>
          <p className="text-xs text-gray-400">your commission starts when they pay</p>
        </div>
        <div className="bg-white border border-gray-100 rounded-xl p-3">
          <p className="text-xs text-gray-500">QR code switched off</p>
          <p className="text-2xl font-bold text-red-500">{lapsed.length}</p>
          <p className="text-xs text-gray-400">a reminder may bring them back</p>
        </div>
      </div>

      <div className="bg-white border border-gray-100 rounded-xl p-4">
        <div className="flex items-baseline justify-between">
          <p className="font-semibold text-sm text-gray-900">Your commission</p>
          <button onClick={() => onOpen("earnings")} className="text-xs text-green-700 underline">Details and payout settings</button>
        </div>
        {loadError && <p className="text-xs text-red-600 mt-2">{loadError}</p>}
        {!summary && !loadError && <p className="text-xs text-gray-400 mt-2">Loading…</p>}
        {summary && (
          <>
            <div className="grid grid-cols-3 gap-2 mt-3 text-center">
              <div><p className="text-xs text-gray-500">This month</p><p className="font-bold text-gray-800">R{summary.thisMonth.toFixed(2)}</p></div>
              <div><p className="text-xs text-gray-500">Waiting</p><p className="font-bold text-green-700">R{summary.unpaid.toFixed(2)}</p></div>
              <div><p className="text-xs text-gray-500">Paid so far</p><p className="font-bold text-gray-800">R{summary.paid.toFixed(2)}</p></div>
            </div>
            <div className="mt-3">
              <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                <div className="h-full bg-green-500" style={{ width: `${progress}%` }} />
              </div>
              <p className="text-xs text-gray-500 mt-1">
                {toGo > 0 ? `R${toGo.toFixed(2)} more until your next payout (minimum R${summary.minPayout}).` : "You have reached the minimum and will be included in the next monthly payout."}
              </p>
            </div>
            <div className="mt-4 flex items-end gap-2 h-24">
              {summary.months.map((m) => (
                <div key={m.month} className="flex-1 flex flex-col items-center justify-end h-full">
                  <p className="text-[10px] text-gray-500 mb-0.5">{m.amount > 0 ? `R${m.amount}` : ""}</p>
                  <div className="w-full bg-green-400 rounded-t" style={{ height: `${Math.max(2, (m.amount / maxBar) * 60)}px`, opacity: m.amount > 0 ? 1 : 0.25 }} />
                  <p className="text-[10px] text-gray-400 mt-1">{monthLabel(m.month)}</p>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="bg-white border border-gray-100 rounded-xl p-4">
        <p className="font-semibold text-sm text-gray-900">Who needs a reminder</p>
        <p className="text-xs text-gray-500 mb-2">
          QR codes that are switched off or switch off within {SOON_DAYS} days. TipMe also sends them an SMS, but a friendly WhatsApp from you often works best.
        </p>
        {needReminder.length === 0 ? (
          <p className="text-xs text-gray-400">Nobody right now. Everyone is up to date.</p>
        ) : (
          <div className="divide-y divide-gray-100">
            {needReminder.map((w) => (
              <div key={w.id} className="py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-800 truncate">{w.name}</p>
                  <p className={`text-xs ${isActive(w, now) ? "text-amber-600" : "text-red-500"}`}>
                    {isActive(w, now) ? `switches off ${formatDate(activeUntil(w))}` : `off since ${formatDate(activeUntil(w))}`}
                  </p>
                </div>
                <a href={reminderLink(w)} target="_blank" rel="noreferrer"
                  className="shrink-0 text-xs font-semibold bg-green-500 hover:bg-green-600 text-white px-3 py-1.5 rounded-lg">
                  WhatsApp
                </a>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex gap-2">
        <button onClick={() => onOpen("add")} className="flex-1 text-sm font-semibold border border-green-300 text-green-700 py-2 rounded-xl hover:bg-green-50">+ Add worker</button>
        <button onClick={() => onOpen("earnings")} className="flex-1 text-sm font-semibold border border-green-300 text-green-700 py-2 rounded-xl hover:bg-green-50">Sign-up link</button>
      </div>
    </div>
  );
}
