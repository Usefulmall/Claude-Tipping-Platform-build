import { useEffect, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";
import { Worker } from "../types";
import { fullShapId, bankLabel, correctedBank } from "../banks";
import { isActive } from "../subscription";

interface Props { workerId: string; }

export default function PublicTipView({ workerId }: Props) {
  const [worker, setWorker] = useState<Worker | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState(false);
  const [reporting, setReporting] = useState(false);

  useEffect(() => {
    async function load() {
      try {
        const snap = await getDoc(doc(db, "workers", workerId));
        if (snap.exists()) {
          setWorker(snap.data() as Worker);
        } else {
          setNotFound(true);
        }
      } catch {
        setNotFound(true);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [workerId]);

  function handleCopy() {
    if (!worker) return;
    navigator.clipboard.writeText(fullShapId(worker.phone, worker.bank));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  // The tipper is the one telling us a tip happened - TipMe has no way to
  // confirm it independently, since the payment never passes through us, and
  // the amount is typed into the tipper's own banking app, so we never know it.
  // All we do is send the worker a courtesy SMS.
  async function handleMarkSent() {
    if (!worker) return;
    setReporting(true);
    try {
      await fetch("/api/notify-tip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: worker.phone, workerName: worker.name }),
      });
    } catch {
      // The SMS is a courtesy notification, not something to block on.
    }
    setReporting(false);
    setSent(true);
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="w-10 h-10 border-4 border-green-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (notFound || !worker) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
        <div className="text-center">
          <div className="text-5xl mb-4">🔍</div>
          <h2 className="text-xl font-bold text-gray-800">Worker not found</h2>
          <p className="text-gray-500 mt-2">This QR code may be invalid or expired.</p>
        </div>
      </div>
    );
  }

  // The worker's subscription has lapsed, so their QR code is switched off.
  if (!isActive(worker)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
        <div className="bg-white rounded-2xl shadow-xl p-8 max-w-sm w-full text-center">
          <div className="text-5xl mb-4">⏸️</div>
          <h2 className="text-xl font-bold text-gray-800">This QR code is inactive</h2>
          <p className="text-gray-500 mt-2 text-sm">
            {worker.name}'s TipMe QR code is not switched on at the moment, so tips cannot be sent from this page.
            You can still thank them in person.
          </p>
        </div>
      </div>
    );
  }

  if (sent) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-green-50 to-emerald-100 p-4">
        <div className="bg-white rounded-2xl shadow-xl p-8 max-w-sm w-full text-center">
          <div className="text-6xl mb-4">🎉</div>
          <h2 className="text-2xl font-bold text-gray-800">Thank you!</h2>
          <p className="text-gray-500 mt-2">
            Your tip for <span className="font-semibold">{worker.name}</span> is on its way, straight to their own bank account.
          </p>
          <button
            onClick={() => setSent(false)}
            className="mt-6 w-full bg-green-500 hover:bg-green-600 text-white font-semibold py-2.5 rounded-xl transition"
          >
            Back
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50 to-emerald-100 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
        <div className="text-center mb-6">
          <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-3 text-3xl">
            💚
          </div>
          <h1 className="text-xl font-bold text-gray-800">Tip {worker.name}</h1>
          <p className="text-sm text-gray-500">{worker.position}</p>
        </div>

        {/* Step 1: tap once to copy the worker's full ShapID */}
        <p className="text-sm font-medium text-gray-700 mb-2">1. Tap to copy {worker.name}'s PayShap ID</p>
        <button
          onClick={handleCopy}
          className={`w-full text-left rounded-xl p-4 mb-2 border-2 transition ${
            copied ? "bg-green-100 border-green-500" : "bg-green-50 border-green-200 hover:border-green-400"
          }`}
        >
          <span className="block text-base font-bold text-gray-800 break-all">{fullShapId(worker.phone, worker.bank)}</span>
          <span className="block text-xs font-semibold text-green-700 mt-1">
            {copied ? "✓ Copied. Now open your banking app" : "Tap here to copy"}
          </span>
        </button>
        <p className="text-xs text-gray-400 mb-5">
          {worker.bank
            ? <>This is {worker.name}'s cellphone number at {bankLabel(worker.bank)}. Use it exactly as shown, including <span className="font-medium">@{correctedBank(worker.bank)}</span>.</>
            : <>This is {worker.name}'s own cellphone number, registered with their bank.</>}
        </p>

        {/* Step 2: the tipper's own banking app */}
        <p className="text-sm font-medium text-gray-700 mb-2">2. In your own banking app</p>
        <ol className="text-sm text-gray-600 space-y-1.5 mb-3 list-decimal list-inside">
          <li>Choose <span className="font-medium">Pay</span>, then <span className="font-medium">PayShap</span> (pay to a ShapID).</li>
          <li><span className="font-medium">Paste</span> the ID you copied, type your tip amount and confirm.</li>
        </ol>
        <p className="text-xs text-gray-500 bg-gray-50 rounded-lg p-2 mb-6">
          Tip {worker.name.split(" ")[0]} often? Save them as a recipient in your banking app. Next time it is just two taps, with nothing to paste.
        </p>

        <button
          onClick={handleMarkSent}
          disabled={reporting}
          className="w-full bg-green-500 hover:bg-green-600 disabled:opacity-50 text-white font-bold py-3 rounded-xl transition text-sm"
        >
          {reporting ? "One moment…" : "I've sent the tip"}
        </button>

        <p className="text-center text-xs text-gray-400 mt-3">Paid directly to {worker.name} via PayShap. TipMe never handles your money.</p>
      </div>
    </div>
  );
}
