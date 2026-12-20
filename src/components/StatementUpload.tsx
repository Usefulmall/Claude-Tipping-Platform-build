import { useState } from "react";
import { auth } from "../firebase";
import { formatDate } from "../subscription";

interface Line {
  key: string;
  date: string;
  description: string;
  amount: number;
  status: "will_extend" | "applied" | "already_applied" | "unmatched" | "review";
  workerName?: string;
  months?: number;
  newUntil?: string;
  currentUntil?: string;
  alreadyActive?: boolean;
  reason?: string;
  commission?: number;
  referrerName?: string;
}

interface Summary { willExtend: number; applied: number; alreadyApplied: number; unmatched: number; review: number; }

interface StatementRow { date: string; description: string; amount: string; }

// Splits one CSV line into fields, allowing "quoted, fields".
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; }
      else quoted = !quoted;
    } else if (c === "," && !quoted) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map((f) => f.trim());
}

// Keeps ONLY incoming PayShap lines. Everything else on the statement
// (wages, loans, card purchases ...) stays on this computer.
function incomingPayShapRows(text: string): { rows: StatementRow[]; total: number } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length === 0) return { rows: [], total: 0 };
  const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const col = (name: string, fallback: number) => {
    const i = header.findIndex((h) => h.includes(name));
    return i >= 0 ? i : fallback;
  };
  const iDate = col("date", 0), iDesc = col("description", 1), iAmount = col("amount", 2);
  const body = header.some((h) => h.includes("date") || h.includes("description")) ? lines.slice(1) : lines;
  const rows: StatementRow[] = [];
  for (const line of body) {
    const f = splitCsvLine(line);
    const amount = parseFloat((f[iAmount] || "").replace(/\s/g, ""));
    if (/payshap/i.test(f[iDesc] || "") && amount > 0) rows.push({ date: f[iDate], description: f[iDesc], amount: String(amount) });
  }
  return { rows, total: body.length };
}

const LABEL: Record<Line["status"], { text: string; cls: string }> = {
  will_extend: { text: "Will extend", cls: "bg-green-100 text-green-700" },
  applied: { text: "Extended", cls: "bg-green-100 text-green-700" },
  already_applied: { text: "Already counted", cls: "bg-gray-100 text-gray-600" },
  unmatched: { text: "No worker matched", cls: "bg-amber-100 text-amber-700" },
  review: { text: "Check by hand", cls: "bg-red-100 text-red-700" },
};

export default function StatementUpload() {
  const [rows, setRows] = useState<StatementRow[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [applied, setApplied] = useState(false);

  async function callServer(send: StatementRow[], apply: boolean) {
    const token = await auth.currentUser?.getIdToken();
    const res = await fetch("/api/statement", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ rows: send, apply }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || "The server could not read the statement.");
    return data as { results: Line[]; summary: Summary };
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setBusy(true); setNote(""); setLines([]); setSummary(null); setApplied(false);
    try {
      const { rows: found, total } = incomingPayShapRows(await file.text());
      setRows(found);
      if (found.length === 0) {
        setNote(`Read ${total} lines, but none is an incoming PayShap payment.`);
      } else {
        const data = await callServer(found, false);
        setLines(data.results);
        setSummary(data.summary);
        setNote(`Read ${total} lines; ${found.length} are incoming PayShap payments (only these were sent to TipMe).`);
      }
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Could not read that file.");
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!summary || summary.willExtend === 0) return;
    const active = lines.filter((l) => l.status === "will_extend" && l.alreadyActive).length;
    const warn = active > 0 ? `\n\n${active} of them are for workers who are already active. Check you did not record those by hand.` : "";
    if (!confirm(`Extend ${summary.willExtend} worker payment(s) now?${warn}`)) return;
    setBusy(true);
    try {
      const data = await callServer(rows, true);
      setLines(data.results);
      setSummary(data.summary);
      setApplied(true);
      setNote(`Done: ${data.summary.applied} payment(s) applied.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Could not apply the payments.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-white border border-gray-100 rounded-xl p-4 mb-4 space-y-3">
      <div>
        <p className="font-semibold text-sm text-gray-900">Match a bank statement</p>
        <p className="text-xs text-gray-500">
          Export your Business Online statement as a CSV and choose it here. Only the incoming PayShap lines are
          sent to TipMe; the rest of the statement stays on your computer. Uploading the same payment twice is safe.
        </p>
      </div>
      <input
        type="file"
        accept=".csv,text/csv"
        disabled={busy}
        onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }}
        className="block w-full text-xs text-gray-600 file:mr-3 file:rounded-lg file:border-0 file:bg-green-50 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-green-700"
      />
      {note && <p className="text-xs text-gray-700">{note}</p>}

      {lines.length > 0 && (
        <div className="space-y-2">
          {lines.map((l) => (
            <div key={l.key} className="border border-gray-100 rounded-lg p-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium text-gray-900">R{l.amount.toFixed(2)} · {l.date}</p>
                  <p className="text-gray-500 break-words">{l.description}</p>
                </div>
                <span className={`shrink-0 rounded-full px-2 py-0.5 font-medium ${LABEL[l.status].cls}`}>{LABEL[l.status].text}</span>
              </div>
              {(l.status === "will_extend" || l.status === "applied") && (
                <p className="mt-1 text-green-700">
                  {l.workerName}: +{l.months} month{l.months === 1 ? "" : "s"}
                  {l.currentUntil && l.status === "will_extend" ? `, ${formatDate(new Date(l.currentUntil))} → ` : ", active until "}
                  {l.newUntil ? formatDate(new Date(l.newUntil)) : ""}
                </p>
              )}
              {(l.status === "will_extend" || l.status === "applied") && l.commission ? (
                <p className="mt-1 text-gray-600">Commission R{l.commission.toFixed(2)} → {l.referrerName || "referrer"}</p>
              ) : null}
              {l.status === "will_extend" && l.alreadyActive && (
                <p className="mt-1 text-amber-700">
                  Already active until {l.currentUntil ? formatDate(new Date(l.currentUntil)) : ""}. If you recorded this
                  payment by hand with “+ Record one paid month”, do not apply it again.
                </p>
              )}
              {(l.status === "unmatched" || l.status === "review") && (
                <p className="mt-1 text-amber-700">{l.reason}{l.workerName ? ` (${l.workerName})` : ""}</p>
              )}
            </div>
          ))}
          {!applied && summary && summary.willExtend > 0 && (
            <button
              onClick={apply}
              disabled={busy}
              className="bg-green-500 hover:bg-green-600 disabled:opacity-50 text-white text-sm font-semibold px-4 py-2 rounded-lg"
            >
              Apply {summary.willExtend} payment{summary.willExtend === 1 ? "" : "s"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
