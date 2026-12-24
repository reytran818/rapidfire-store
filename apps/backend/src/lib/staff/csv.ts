import { toCsv } from "../../modules/affiliate/lib/csv"

export const AUDIT_CSV_COLUMNS = ["When (UTC)", "Staff user", "Role", "Action", "Outcome", "Target", "Summary", "Amount", "Status", "IP digest"]

export type AuditCsvRow = {
  created_at: Date | string
  actor_id: string | null
  actor_role: string | null
  action: string
  outcome: string
  target_type: string | null
  target_id: string | null
  summary: string | null
  amount: unknown
  status_code: number | null
  ip_digest: string | null
}

/** Activity-log rows to CSV. Every cell goes through the shared formula guard (affiliate csv helper). */
export function auditCsv(rows: AuditCsvRow[]): string {
  return toCsv(
    AUDIT_CSV_COLUMNS,
    rows.map((r) => [
      new Date(r.created_at).toISOString(),
      r.actor_id ?? "",
      r.actor_role ?? "",
      r.action,
      r.outcome,
      r.target_type && r.target_id ? `${r.target_type}:${r.target_id}` : (r.target_id ?? ""),
      r.summary ?? "",
      r.amount === null || r.amount === undefined ? "" : String(r.amount),
      r.status_code ?? "",
      r.ip_digest ?? "",
    ])
  )
}
