import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ordersExportCsv } from "../../../../lib/exports/csv"
import { loadOrderExportRows, MAX_EXPORT_ROWS } from "../../../../lib/exports/load"
import { dbOf } from "../../../../lib/inventory/settle"
import { cachedOrderFacts } from "../../../../lib/reports/facts"
import { paramsFrom, SalesQuerySchema } from "../../../../lib/reports/range"
import { parseOrThrow } from "../../inventory-ops/helpers"
import { logExport, requirePiiAcknowledgement, sendCsv } from "../helpers"

// GET /admin/exports/orders?confirm_pii=true&from=&to=&include_legacy=&exclude_testers=
// Orders in a date range (default last 30 days) with payment method, status, ship-to name/city/state/postal,
// email and an items line. PERSONAL DATA: admin only, needs confirm_pii=true, logged by count and actor.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  requirePiiAcknowledgement(req)
  const q = parseOrThrow(SalesQuerySchema, req.query)
  const params = paramsFrom(q)
  const db = dbOf(req.scope)
  const facts = (await cachedOrderFacts(req.scope))
    .filter(
      (f) =>
        f.day >= params.from &&
        f.day <= params.to &&
        f.status !== "draft" &&
        (params.include_legacy || !f.legacy) &&
        !(params.exclude_testers && f.tester)
    )
    .sort((a, b) => a.placed_at.localeCompare(b.placed_at))
    .slice(0, MAX_EXPORT_ROWS)
  const rows = await loadOrderExportRows(db, facts)
  await logExport(req, "orders", rows.length)
  sendCsv(res, `orders-${params.from}-to-${params.to}.csv`, ordersExportCsv(rows))
}
