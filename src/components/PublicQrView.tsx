import { useEffect, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";
import { Worker } from "../types";
import { fullShapId } from "../banks";
import QrCodeCard from "./QrCodeCard";
import { SubscriptionBanner } from "./WorkerQrPage";

// The page a worker reaches from the SMS we send them: /?qr=<their id>.
// It shows their QR code so they can save a screenshot or print it, without
// needing to log in. (Everything shown here is already public on their tip page.)
export default function PublicQrView({ workerId }: { workerId: string }) {
  const [worker, setWorker] = useState<Worker | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getDoc(doc(db, "workers", workerId))
      .then((snap) => setWorker(snap.exists() ? (snap.data() as Worker) : null))
      .catch(() => setWorker(null))
      .finally(() => setLoading(false));
  }, [workerId]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="w-10 h-10 border-4 border-green-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!worker) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4 text-center">
        <div>
          <div className="text-5xl mb-4">🔍</div>
          <h2 className="text-xl font-bold text-gray-800">QR code not found</h2>
          <p className="text-gray-500 mt-2 text-sm">This link may be wrong or the registration was removed.</p>
        </div>
      </div>
    );
  }

  const firstName = worker.name.split(" ")[0];

  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50 to-emerald-100 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
        <div className="text-center mb-4">
          <div className="text-4xl mb-2">👋</div>
          <h1 className="text-xl font-bold text-gray-800">Hello {firstName}</h1>
          <p className="text-sm text-gray-500">This is your personal TipMe QR code.</p>
        </div>

        <SubscriptionBanner worker={worker} />

        <QrCodeCard worker={worker} baseUrl={window.location.origin} large />

        <div className="mt-4 bg-gray-50 border border-gray-200 rounded-lg p-3 text-center">
          <p className="text-xs text-gray-500">Customers will pay this PayShap ID</p>
          <p className="font-mono font-semibold text-gray-800 text-sm break-all">{fullShapId(worker.phone, worker.bank)}</p>
        </div>

        <div className="mt-5 space-y-2 text-sm text-gray-600">
          <h2 className="font-bold text-gray-800">What to do next</h2>
          <ol className="list-decimal pl-5 space-y-2">
            <li>Save this QR code: take a screenshot, or tap <b>Print QR</b> to print a card you can wear.</li>
            <li>Make sure PayShap (your ShapID) is switched on for your cellphone number in your own banking app.</li>
          </ol>
        </div>
      </div>
    </div>
  );
}
