// Limits on the "someone reported sending you a tip" courtesy SMS.
// The tip page is public (anyone can scan a QR code), so without limits a
// person could trigger endless SMS messages and drain the SMS credits.
// The server only ever sends to the worker's own saved number, and only:
//   - once every 2 minutes per worker,
//   - up to 20 a day per worker,
//   - up to 500 a day in total across the whole platform.
import { dayKey } from "./reminders.js";

export const TIP_SMS_COOLDOWN_MS = 2 * 60 * 1000;
export const TIP_SMS_DAILY_PER_WORKER = 20;
export const TIP_SMS_DAILY_TOTAL = 500;

// Returns true (and records it) if a tip SMS may be sent for this worker now.
export async function claimTipSms(db, workerId, now = new Date()) {
  const today = dayKey(now);
  const workerRef = db.collection("smsLog").doc(`tip_${workerId}`);
  const totalRef = db.collection("smsLog").doc(`tip_total_${today}`);
  return db.runTransaction(async (tx) => {
    const [w, t] = await Promise.all([tx.get(workerRef), tx.get(totalRef)]);
    const last = w.exists ? w.data() : {};
    const sentToday = last.day === today ? last.count || 0 : 0;
    const totalToday = t.exists ? t.data().count || 0 : 0;
    if (last.lastSentAt && now.getTime() - new Date(last.lastSentAt).getTime() < TIP_SMS_COOLDOWN_MS) return false;
    if (sentToday >= TIP_SMS_DAILY_PER_WORKER) return false;
    if (totalToday >= TIP_SMS_DAILY_TOTAL) return false;
    tx.set(workerRef, { day: today, count: sentToday + 1, lastSentAt: now.toISOString() });
    tx.set(totalRef, { count: totalToday + 1 });
    return true;
  });
}
