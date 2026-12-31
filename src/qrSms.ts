import { auth } from "./firebase";

// Asks the server to SMS a worker the link to their QR code. Resolves when the
// SMS has been handed to the SMS provider; throws a readable message otherwise.
export async function sendQrSms(workerId: string): Promise<void> {
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch("/api/send-qr-sms", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ workerId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || "The SMS could not be sent.");
}
