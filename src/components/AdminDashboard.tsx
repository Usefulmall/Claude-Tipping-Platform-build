import { useEffect, useState } from "react";
import { signOut } from "firebase/auth";
import { collection, doc, onSnapshot, updateDoc } from "firebase/firestore";
import { auth, db } from "../firebase";
import { AppUser, Tip, Worker } from "../types";
import { fullShapId } from "../banks";
import StatementUpload from "./StatementUpload";
import CommissionPayouts from "./CommissionPayouts";
import { sendQrSms } from "../qrSms";
import { activeUntil, extendedUntil, formatDate, inFreeMonth, isActive } from "../subscription";

interface Props { user: AppUser; }

export default function AdminDashboard({ user }: Props) {
  const [tips, setTips] = useState<Tip[]>([]);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [tab, setTab] = useState<"workers" | "commissions" | "tips">("workers");
  const [reminderMsg, setReminderMsg] = useState("");
  const [sending, setSending] = useState(false);
  const [correctingId, setCorrectingId] = useState("");
  const [correctDate, setCorrectDate] = useState("");

  useEffect(() => {
    const unsub1 = onSnapshot(collection(db, "tips"), (snap) => {
      const all = snap.docs.map((d) => d.data() as Tip);
      setTips(all.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
    });
    const unsub2 = onSnapshot(collection(db, "workers"), (snap) => {
      const all = snap.docs.map((d) => d.data() as Worker);
      // Newest registrations first, so a brand-new sign-up is easy to spot.
      setWorkers(all.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
    });
    return () => { unsub1(); unsub2(); };
  }, []);

  // Every tip here is self-reported by the tipper (TipMe never processes the
  // payment, so it has no way to confirm one happened). This is an activity
  // indicator across the whole platform, not a reconciled revenue figure —
  // TipMe no longer earns anything from the tip itself.
  const totalReported = tips.reduce((sum, t) => sum + t.amount, 0);
  const activeCount = workers.filter((w) => isActive(w)).length;

  // Records one more paid month for a worker (used until payments are matched automatically).
  async function extendOneMonth(w: Worker) {
    if (!confirm(`Record one more paid month for ${w.name}?\n\nNote: this does NOT credit commission to their employer or marketer. For real payments, use the bank statement upload instead.`)) return;
    await updateDoc(doc(db, "workers", w.id), { paidUntil: extendedUntil(w) });
  }

  // Sets a worker's active-until date by hand, to fix a mistake. The QR code stays
  // active through the end of the chosen day (South African time).
  async function saveCorrectedDate(w: Worker) {
    const until = new Date(`${correctDate}T23:59:59+02:00`);
    if (!correctDate || Number.isNaN(until.getTime())) return;
    if (!confirm(`Set ${w.name}'s QR code to be active until ${formatDate(until)}?`)) return;
    await updateDoc(doc(db, "workers", w.id), { paidUntil: until.toISOString() });
    setCorrectingId("");
  }

  // Asks the server to send the reminder SMS messages that are due today.
  async function sendRemindersNow(force = false) {
    const question = force
      ? "Re-send the reminders that are due, EVEN IF they were already sent before? A worker may get the same message twice."
      : "Send the reminder SMS messages that are due today?";
    if (!confirm(question)) return;
    setSending(true);
    setReminderMsg("");
    try {
      const token = await auth.currentUser?.getIdToken();
      const res = await fetch("/api/run-reminders", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
      });
      const data = await res.json();
      if (!res.ok) setReminderMsg(data.message || "Could not send reminders.");
      else if (data.noSms > 0) setReminderMsg("The SMS service is not switched on yet (the SMS login is missing on the server), so nothing was sent.");
      else {
        const why = data.failed > 0 && data.errors?.length ? ` Reason: ${data.errors.join(" | ")}` : "";
        const states = Object.entries(data.statuses || {}).map(([k, n]) => `${k} x${n}`).join(", ");
        const bulk = states ? ` SMS provider says: ${states}.` : "";
        setReminderMsg(`Done: ${data.sent} SMS sent, ${data.skipped} not due, ${data.failed} failed.${bulk}${why}`);
      }
    } catch {
      setReminderMsg("Could not reach the server.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="bg-white border-b border-gray-200 px-4 py-4 flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold text-gray-800 flex items-center gap-2">
            <img src="/tipme-icon.png" alt="TipMe" className="w-6 h-6 object-contain" />
            TipMe Admin
          </h1>
          <p className="text-xs text-gray-500">{user.name} · Administrator</p>
        </div>
        <button onClick={() => signOut(auth)} className="text-sm text-gray-500 hover:text-red-500">
          Sign out
        </button>
      </header>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 p-4">
        <div className="bg-white rounded-xl p-4 border border-gray-100">
          <p className="text-xs text-gray-500 mb-1">Registered Workers</p>
          <p className="text-2xl font-bold text-blue-600">{workers.length}</p>
          <p className="text-xs text-gray-400">{activeCount} active · {workers.length - activeCount} inactive</p>
        </div>
        <div className="bg-white rounded-xl p-4 border border-gray-100">
          <p className="text-xs text-gray-500 mb-1">Tips Reported (all time)</p>
          <p className="text-2xl font-bold text-green-600">R{totalReported.toFixed(2)}</p>
          <p className="text-xs text-gray-400">{tips.length} self-reported tips</p>
        </div>
      </div>

      <div className="flex border-b border-gray-200 mx-4">
        {(["workers", "commissions", "tips"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`flex-1 py-2 text-sm font-medium transition border-b-2 ${
              tab === t ? "border-green-500 text-green-600" : "border-transparent text-gray-500"
            }`}
          >
            {t === "workers" ? `Workers (${workers.length})` : t === "commissions" ? "Commissions" : `Tips (${tips.length})`}
          </button>
        ))}
      </div>

      {tab === "workers" && (
        <div className="p-4 space-y-3 pb-8">
          <div className="bg-white rounded-xl border border-gray-100 p-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-gray-500">
              Reminder SMS messages go out automatically every day. You can also send today's now.
            </p>
            <button
              onClick={() => sendRemindersNow(false)}
              disabled={sending}
              className="text-xs font-semibold bg-green-500 hover:bg-green-600 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg"
            >
              {sending ? "Sending…" : "Send reminders now"}
            </button>
            <button
              onClick={() => sendRemindersNow(true)}
              disabled={sending}
              className="w-full text-left text-xs text-gray-500 underline disabled:opacity-50"
            >
              Re-send reminders that were already sent (use only if they never arrived)
            </button>
            {reminderMsg && <p className="w-full text-xs text-gray-700">{reminderMsg}</p>}
          </div>

          <StatementUpload />

          {workers.length === 0 ? (
            <div className="text-center py-12 text-gray-400">
              <p className="text-4xl mb-2">👷</p>
              <p>No workers registered yet.</p>
            </div>
          ) : (
            workers.map((w) => {
              const active = isActive(w);
              return (
                <div key={w.id} className="bg-white rounded-xl border border-gray-100 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-gray-800 text-sm">{w.name}</p>
                      <p className="text-xs text-gray-500">{w.position} · {w.employerId === "self" ? "Individual" : "Via employer or marketer"}</p>
                      <p className="text-xs text-gray-500 font-mono break-all mt-1">{fullShapId(w.phone, w.bank)}</p>
                      <p className="text-xs text-gray-400 mt-1">Registered {formatDate(new Date(w.createdAt))}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                        active ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"
                      }`}>
                        {active ? (inFreeMonth(w) ? "free month" : "active") : "inactive"}
                      </span>
                      <p className="text-xs text-gray-500 mt-1">
                        {active ? "until" : "since"} {formatDate(activeUntil(w))}
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <button
                      onClick={() => extendOneMonth(w)}
                      className="text-xs font-semibold border border-green-300 text-green-700 px-3 py-1.5 rounded-lg hover:bg-green-50"
                    >
                      + Record one paid month
                    </button>
                    <button
                      onClick={async () => {
                        if (!confirm(`SMS ${w.name} a link to their QR code?`)) return;
                        try { await sendQrSms(w.id); alert("SMS sent."); }
                        catch (e: any) { alert(e.message); }
                      }}
                      className="text-xs font-semibold border border-green-300 text-green-700 px-3 py-1.5 rounded-lg hover:bg-green-50"
                    >
                      SMS QR link
                    </button>
                    {correctingId !== w.id && (
                      <button
                        onClick={() => {
                          setCorrectingId(w.id);
                          setCorrectDate(new Date(activeUntil(w).getTime() + 2 * 60 * 60 * 1000).toISOString().slice(0, 10));
                        }}
                        className="text-xs text-gray-500 underline"
                      >
                        Correct date
                      </button>
                    )}
                  </div>
                  {correctingId === w.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-gray-500">Active through:</span>
                      <input
                        type="date"
                        value={correctDate}
                        onChange={(e) => setCorrectDate(e.target.value)}
                        className="border border-gray-300 rounded-lg px-2 py-1"
                      />
                      <button onClick={() => saveCorrectedDate(w)} className="font-semibold text-green-700 border border-green-300 rounded-lg px-3 py-1 hover:bg-green-50">Set</button>
                      <button onClick={() => setCorrectingId("")} className="text-gray-500 underline">Cancel</button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === "commissions" && <CommissionPayouts />}

      {tab === "tips" && (
        <>
          <div className="mx-4 my-4 bg-amber-50 border border-amber-200 rounded-xl p-3">
            <p className="text-xs text-amber-800">
              Tips are paid directly between tipper and worker via PayShap — TipMe never sees the money. These
              figures are self-reported by tippers tapping "I've sent the tip" and are not a confirmed payment record.
            </p>
          </div>

          <div className="px-4 space-y-3 pb-8">
            {tips.length === 0 ? (
              <div className="text-center py-12 text-gray-400">
                <p className="text-4xl mb-2">📭</p>
                <p>No tips reported yet.</p>
              </div>
            ) : (
              tips.map((t) => (
                <div key={t.id} className="bg-white rounded-xl border border-gray-100 p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="font-semibold text-gray-800 text-sm">{t.workerName}</p>
                      <p className="text-xs text-gray-400">{new Date(t.createdAt).toLocaleDateString()}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-bold text-green-600 text-lg">R{t.amount.toFixed(2)}</p>
                      <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-amber-100 text-amber-700">
                        self-reported
                      </span>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
