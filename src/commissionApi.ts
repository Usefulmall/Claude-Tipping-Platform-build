import { auth } from "./firebase";

// What the server tells an employer or marketer about their own commission.
export interface CommissionSummary {
  minPayout: number;
  unpaid: number;
  paid: number;
  thisMonth: number;
  months: { month: string; amount: number }[]; // last 6 months, oldest first ("2026-12")
  recent: { workerName: string; months: number; amount: number; paymentDate: string; paidAt: string | null }[];
}

export async function fetchCommissionSummary(): Promise<CommissionSummary> {
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch("/api/my-commissions", { headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || "Could not load your earnings.");
  return data as CommissionSummary;
}
