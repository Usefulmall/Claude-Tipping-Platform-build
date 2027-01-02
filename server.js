import "dotenv/config";
import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import https from "https";
import fs from "fs";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { runReminders, dayKey, interpretSmsPortalReply, activeUntil } from "./reminders.js";
import { claimTipSms } from "./smslimits.js";
import { processStatement } from "./statement.js";
import { payoutOverview, markPaid, personalSummary } from "./commissions.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: "1mb" }));

// A few standard browser protections.
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  next();
});

// ─── Secrets ──────────────────────────────────────────────────────────────────
// A secret can be saved on Render either as an environment variable or as a
// "Secret File" (which appears at /etc/secrets/<NAME>). Look in both places.
function getSecret(name) {
  if (process.env[name]) return process.env[name].trim();
  for (const dir of ["/etc/secrets", process.cwd(), __dirname]) {
    try {
      const value = fs.readFileSync(path.join(dir, name), "utf8").trim();
      if (value) return value;
    } catch {
      // not in this folder, try the next one
    }
  }
  return "";
}

// ─── SMS sending ──────────────────────────────────────────────────────────────
// SMSPortal is used when its login (SMSPORTAL_CLIENT_ID and SMSPORTAL_API_SECRET)
// is saved on Render; otherwise the older BulkSMS login is used.
function sendSms(toNumber, messageBody) {
  if (getSecret("SMSPORTAL_CLIENT_ID") && getSecret("SMSPORTAL_API_SECRET")) {
    return sendViaSmsPortal(toNumber, messageBody);
  }
  return sendViaBulkSms(toNumber, messageBody);
}

function smsConfigured() {
  return !!((getSecret("SMSPORTAL_CLIENT_ID") && getSecret("SMSPORTAL_API_SECRET")) || getSecret("BULKSMS_USERNAME"));
}

function sendViaSmsPortal(toNumber, messageBody) {
  return new Promise((resolve, reject) => {
    const credentials = Buffer.from(
      `${getSecret("SMSPORTAL_CLIENT_ID")}:${getSecret("SMSPORTAL_API_SECRET")}`
    ).toString("base64");
    const body = JSON.stringify({ Messages: [{ Content: messageBody, Destination: toNumber }] });
    const req = https.request(
      {
        hostname: "rest.smsportal.com", port: 443, path: "/v1/bulkmessages", method: "POST",
        headers: {
          Authorization: `Basic ${credentials}`,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          try {
            const out = interpretSmsPortalReply(res.statusCode, raw);
            console.log(`[SMS] SMSPortal accepted the message (credits left: ${out[0].remainingBalance})`);
            resolve(out);
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function sendViaBulkSms(toNumber, messageBody) {
  return new Promise((resolve, reject) => {
    const username = getSecret("BULKSMS_USERNAME");
    const password = getSecret("BULKSMS_PASSWORD");
    if (!username || !password) {
      console.warn("[SMS] BULKSMS credentials not set — skipping SMS");
      return resolve({ skipped: true });
    }
    const credentials = Buffer.from(`${username}:${password}`).toString("base64");
    const body = JSON.stringify([{ to: [{ address: toNumber }], body: messageBody }]);
    const options = {
      hostname: "api.bulksms.com", port: 443, path: "/v1/messages", method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
    };
    const req = https.request(options, (res) => {
      let raw = "";
      res.on("data", (c) => (raw += c));
      res.on("end", () => {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(JSON.parse(raw));
        else reject(new Error(`BulkSMS failed (${res.statusCode}): ${raw}`));
      });
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function toInternationalSaNumber(raw) {
  const digits = (raw || "").replace(/\D/g, "");
  if (digits.startsWith("27")) return digits;
  if (digits.startsWith("0")) return "27" + digits.slice(1);
  return digits;
}

// ─── POST /api/notify-tip ──────────────────────────────────────────────────────
// Called by the tip page when a tipper taps "I've sent the tip". TipMe never
// sees the actual PayShap payment, so this is a courtesy SMS based on the
// tipper's own self-report - not a confirmed-payment notification.
// The page is public, so the server only accepts a worker id, looks the worker
// up itself, sends to that worker's own saved number, and applies limits
// (see smslimits.js). It always answers 200 so the tipper never sees an error.
app.post("/api/notify-tip", async (req, res) => {
  const workerId = req.body && req.body.workerId;
  if (typeof workerId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(workerId)) {
    return res.status(400).json({ status: false, message: "Missing worker" });
  }
  if (!getAdminApp() || !smsConfigured()) return res.json({ status: false });

  try {
    const db = getDb();
    const snap = await db.collection("workers").doc(workerId).get();
    if (!snap.exists) return res.json({ status: false });
    const worker = snap.data();
    if (activeUntil(worker).getTime() <= Date.now()) return res.json({ status: false }); // QR switched off
    if (!(await claimTipSms(db, workerId))) return res.json({ status: false }); // limit reached

    const message = "TipMe: Someone reported sending you a tip via PayShap. Check your banking app to confirm it's arrived. - TipMe Platform";
    await sendSms(toInternationalSaNumber(worker.phone), message);
    return res.json({ status: true });
  } catch (err) {
    console.error(`[SMS] Could not notify worker ${workerId}:`, err.message);
    return res.json({ status: false });
  }
});

// ─── Subscription reminders ────────────────────────────────────────────────────
// The server reads the workers straight from the database with a private
// service-account key (env var FIREBASE_SERVICE_ACCOUNT, the whole JSON file
// pasted in). Without the key the rest of the site still works; only the
// reminder SMS messages are switched off.
let adminApp = null;
function getAdminApp() {
  if (adminApp) return adminApp;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) return null;
  try {
    adminApp = getApps()[0] || initializeApp({ credential: cert(JSON.parse(raw)) });
    return adminApp;
  } catch (err) {
    console.error("[Reminders] FIREBASE_SERVICE_ACCOUNT is not valid:", err.message);
    return null;
  }
}

function getDb() {
  const appInstance = getAdminApp();
  if (!appInstance) return null;
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "firebase-applet-config.json"), "utf8"));
  return getFirestore(appInstance, config.firestoreDatabaseId);
}

async function sendDueReminders(force = false) {
  const db = getDb();
  if (!db) throw new Error("Reminders are not set up: FIREBASE_SERVICE_ACCOUNT is missing.");
  return runReminders({
    listWorkers: async () => (await db.collection("workers").get()).docs.map((d) => d.data()),
    sendSms,
    markSent: (workerId, marker) => db.collection("workers").doc(workerId).update({ lastReminder: marker }),
    toInternational: toInternationalSaNumber,
    force,
  });
}

// True when the request comes from a signed-in TipMe admin.
async function isAdminRequest(req) {
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return false;
  const appInstance = getAdminApp();
  if (!appInstance) return false;
  try {
    const decoded = await getAuth(appInstance).verifyIdToken(token);
    const snap = await getDb().collection("users").doc(decoded.uid).get();
    return snap.exists && snap.data().role === "admin";
  } catch {
    return false;
  }
}

// The signed-in person's id and role, or null.
async function signedInUser(req) {
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token || !getAdminApp()) return null;
  try {
    const decoded = await getAuth(getAdminApp()).verifyIdToken(token);
    const snap = await getDb().collection("users").doc(decoded.uid).get();
    return snap.exists ? { uid: decoded.uid, role: snap.data().role } : null;
  } catch {
    return null;
  }
}

// A reminder run can be started by a signed-in admin (the button on the Admin
// page) or by an outside timer that knows CRON_SECRET (optional).
async function isAllowedToRun(req) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.get("x-cron-secret") === secret) return true;
  return isAdminRequest(req);
}

app.post("/api/run-reminders", async (req, res) => {
  if (!getAdminApp()) {
    return res.status(503).json({ message: "Reminders are not set up yet (the server is missing its database key)." });
  }
  if (!(await isAllowedToRun(req))) return res.status(403).json({ message: "Not allowed." });
  try {
    const force = req.body && req.body.force === true;
    const result = await sendDueReminders(force);
    console.log(`[Reminders] Run finished${force ? " (forced re-send)" : ""}:`, JSON.stringify(result));
    return res.json(result);
  } catch (err) {
    console.error("[Reminders] Run failed:", err.message);
    return res.status(500).json({ message: "Could not send reminders." });
  }
});

// ─── Bank statement matching ──────────────────────────────────────────────────
// The browser sends only the incoming PayShap lines of a statement. Each line
// that carries a registered worker's cellphone number and a whole number of
// R20 months extends that worker. A fingerprint of every counted line is kept
// in the "payments" collection, so the same payment is never counted twice.
app.post("/api/statement", async (req, res) => {
  if (!getAdminApp()) {
    return res.status(503).json({ message: "Not set up yet (the server is missing its database key)." });
  }
  if (!(await isAdminRequest(req))) return res.status(403).json({ message: "Not allowed." });

  const rows = req.body && req.body.rows;
  if (!Array.isArray(rows) || rows.length > 500) {
    return res.status(400).json({ message: "Please send between 0 and 500 payment lines." });
  }
  const apply = req.body.apply === true;

  try {
    const { results, summary } = await processStatement(getDb(), rows, apply);
    console.log(`[Statement] ${apply ? "Applied" : "Previewed"}:`, JSON.stringify(summary));
    return res.json({ results, summary });
  } catch (err) {
    console.error("[Statement] Failed:", err.message);
    return res.status(500).json({ message: "Could not read the statement." });
  }
});

// ─── POST /api/send-qr-sms ───────────────────────────────────────────────────
// SMSes a worker the link to their own QR code page (an SMS cannot carry a
// picture). Allowed for an admin, the employer or marketer who captured the
// worker, or the worker themselves. Each worker can be sent one every 10
// minutes, which protects the SMS credits from double taps and misuse.
const QR_SMS_COOLDOWN_MS = 10 * 60 * 1000;

// Plain letters only, so the SMS stays in the cheap single-part character set.
function plainFirstName(name) {
  const first = String(name || "").trim().split(/\s+/)[0] || "";
  return first.normalize("NFD").replace(/[^A-Za-z' -]/g, "").slice(0, 20);
}

function qrSmsText(worker, baseUrl) {
  const first = plainFirstName(worker.name);
  return `TipMe: Hi${first ? " " + first : ""}, your QR code is ready. Open it here to view, save or print it: ${baseUrl}/?qr=${worker.id}`;
}

app.post("/api/send-qr-sms", async (req, res) => {
  if (!getAdminApp()) return res.status(503).json({ message: "Not set up yet (the server is missing its database key)." });
  if (!smsConfigured()) return res.status(503).json({ message: "SMS is not set up on the server yet." });
  const me = await signedInUser(req);
  if (!me) return res.status(403).json({ message: "Not allowed." });
  const workerId = req.body && req.body.workerId;
  if (typeof workerId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(workerId)) {
    return res.status(400).json({ message: "Missing worker." });
  }
  try {
    const db = getDb();
    const snap = await db.collection("workers").doc(workerId).get();
    if (!snap.exists) return res.status(404).json({ message: "Worker not found." });
    const worker = snap.data();
    if (!(me.role === "admin" || me.uid === worker.employerId || me.uid === worker.id)) {
      return res.status(403).json({ message: "Not allowed." });
    }
    const logRef = db.collection("smsLog").doc(`qr_${workerId}`);
    const log = await logRef.get();
    if (log.exists && Date.now() - new Date(log.data().lastSentAt).getTime() < QR_SMS_COOLDOWN_MS) {
      return res.status(429).json({ message: "A QR link was sent to this number a few minutes ago. Please wait 10 minutes before sending another." });
    }
    const baseUrl = process.env.PUBLIC_BASE_URL || "https://tipme.africa";
    await sendSms(toInternationalSaNumber(worker.phone), qrSmsText(worker, baseUrl));
    await logRef.set({
      lastSentAt: new Date().toISOString(),
      lastSentBy: me.uid,
      count: ((log.exists && log.data().count) || 0) + 1,
    });
    console.log(`[SMS] QR link sent for worker ${workerId} by ${me.role}`);
    return res.json({ status: true });
  } catch (err) {
    console.error("[SMS] QR link failed:", err.message);
    return res.status(502).json({ message: "The SMS could not be sent. Please try again later." });
  }
});

// ─── Referral commission ──────────────────────────────────────────────────────
// Half of every paid month goes to the employer or marketer who captured the
// worker. The admin sees everyone's unpaid balance and marks people as paid
// once the money has gone out by PayShap.
app.get("/api/commissions", async (req, res) => {
  if (!getAdminApp()) return res.status(503).json({ message: "Not set up yet (the server is missing its database key)." });
  if (!(await isAdminRequest(req))) return res.status(403).json({ message: "Not allowed." });
  try {
    return res.json(await payoutOverview(getDb()));
  } catch (err) {
    console.error("[Commissions] Overview failed:", err.message);
    return res.status(500).json({ message: "Could not load commissions." });
  }
});

app.post("/api/commissions/paid", async (req, res) => {
  if (!getAdminApp()) return res.status(503).json({ message: "Not set up yet (the server is missing its database key)." });
  if (!(await isAdminRequest(req))) return res.status(403).json({ message: "Not allowed." });
  const payouts = req.body && req.body.payouts;
  if (!Array.isArray(payouts) || payouts.length === 0 || payouts.length > 200 ||
      !payouts.every((p) => p && typeof p.referrerId === "string" && Number.isFinite(Number(p.amount)))) {
    return res.status(400).json({ message: "Please send between 1 and 200 payouts." });
  }
  try {
    const result = await markPaid(getDb(), payouts);
    console.log(`[Commissions] Marked paid:`, JSON.stringify({ batch: result.batchId, paid: result.done.length, skipped: result.skipped.length }));
    return res.json(result);
  } catch (err) {
    console.error("[Commissions] Mark paid failed:", err.message);
    return res.status(500).json({ message: "Could not mark commissions as paid." });
  }
});

// An employer's or marketer's own earnings.
app.get("/api/my-commissions", async (req, res) => {
  if (!getAdminApp()) return res.status(503).json({ message: "Not set up yet." });
  const me = await signedInUser(req);
  if (!me || (me.role !== "employer" && me.role !== "marketer")) return res.status(403).json({ message: "Not allowed." });
  try {
    return res.json(await personalSummary(getDb(), me.uid));
  } catch (err) {
    console.error("[Commissions] Personal summary failed:", err.message);
    return res.status(500).json({ message: "Could not load your earnings." });
  }
});

// Once a day, from 08:00 South African time, check who is due a reminder.
// (Each worker's lastReminder marker stops any message going out twice, so an
// extra or repeated run is harmless.)
let lastAutoRunDay = "";
function startDailyReminderTimer() {
  const tick = async () => {
    const now = new Date();
    const sastHour = (now.getUTCHours() + 2) % 24;
    const today = dayKey(now);
    if (sastHour < 8 || lastAutoRunDay === today) return;
    lastAutoRunDay = today;
    try {
      const result = await sendDueReminders();
      console.log("[Reminders] Daily run:", JSON.stringify(result));
    } catch (err) {
      console.error("[Reminders] Daily run failed:", err.message);
      lastAutoRunDay = ""; // try again at the next check
    }
  };
  setInterval(tick, 30 * 60 * 1000);
  setTimeout(tick, 60 * 1000);
}

// ─── Health check ──────────────────────────────────────────────────────────────
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", sms: smsConfigured(), reminders: !!process.env.FIREBASE_SERVICE_ACCOUNT });
});

// ─── Serve built React frontend ────────────────────────────────────────────────
const distPath = __dirname;
app.use(express.static(distPath));
app.get("*", (_req, res) => {
  res.sendFile(path.join(distPath, "index.html"));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`[TipMe] Running on port ${PORT}`);
  console.log(`[TipMe] SMS: ${smsConfigured() ? "✅ configured" : "⚠️  not configured"}`);
  console.log(`[TipMe] Reminders: ${process.env.FIREBASE_SERVICE_ACCOUNT ? "✅ configured" : "⚠️  not configured"}`);
  if (process.env.FIREBASE_SERVICE_ACCOUNT) startDailyReminderTimer();
});
