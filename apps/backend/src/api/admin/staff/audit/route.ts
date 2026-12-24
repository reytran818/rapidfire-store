import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { auditFiltersFromQuery, pageFromQuery } from "../../../../lib/staff/audit-query"
import { staffService } from "../../../../lib/staff/service"
import { displayName, usersById } from "../../../../lib/staff/users"

// GET /admin/staff/audit?actor_id=&role=&action=&outcome=&target_id=&target_type=&money=1&from=&to=&limit=&offset=
// Newest first, paged (max 100). Needs `audit.view`. Rows hold ids, words and amounts only (lib/staff/audit-summary.ts).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { limit, offset } = pageFromQuery(req.query)
  const [rows, count] = await staffService(req.scope).listAndCountStaffAuditEntries(auditFiltersFromQuery(req.query), {
    take: limit,
    skip: offset,
    order: { created_at: "DESC" },
  })
  const users = await usersById(req.scope, rows.map((r) => r.actor_id ?? ""))
  res.json({
    count,
    limit,
    offset,
    entries: rows.map((r) => ({
      id: r.id,
      created_at: r.created_at,
      actor_id: r.actor_id,
      actor: r.actor_id ? displayName(users.get(r.actor_id), r.actor_id) : "(not signed in)",
      actor_role: r.actor_role,
      action: r.action,
      outcome: r.outcome,
      status_code: r.status_code,
      method: r.method,
      path: r.path,
      target_type: r.target_type,
      target_id: r.target_id,
      summary: r.summary,
      changes: r.changes,
      amount: r.amount === null || r.amount === undefined ? null : Number(r.amount),
      ip_digest: r.ip_digest ? String(r.ip_digest).slice(0, 12) : null,
    })),
  })
}
