import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { recordAudit, staffIpDigest } from "../../../../../lib/staff/audit"
import { auditFiltersFromQuery } from "../../../../../lib/staff/audit-query"
import { auditCsv } from "../../../../../lib/staff/csv"
import { staffService } from "../../../../../lib/staff/service"
import { userIdOf } from "../../../../../lib/staff/http"

const MAX_ROWS = 10_000

// GET /admin/staff/audit/export.csv?<same filters as the list>
// At most 10,000 rows, newest first, formula-guarded cells. Needs `audit.export`; every export is logged.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const [rows] = await staffService(req.scope).listAndCountStaffAuditEntries(auditFiltersFromQuery(req.query), {
    take: MAX_ROWS,
    order: { created_at: "DESC" },
  })
  await recordAudit(req.scope, {
    actorId: userIdOf(req),
    action: "audit.exported",
    source: "explicit",
    method: "GET",
    path: "/admin/staff/audit/export.csv",
    statusCode: 200,
    summary: `${rows.length} rows exported`,
    ipDigest: staffIpDigest(req as never),
  })
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", `attachment; filename="staff-activity-${new Date().toISOString().slice(0, 10)}.csv"`)
  res.setHeader("Cache-Control", "private, no-store")
  res.send("﻿" + auditCsv(rows))
}
