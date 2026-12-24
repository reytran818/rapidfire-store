import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { dbOf } from "../../../../lib/inventory/settle"
import { DEFAULT_LATE_HOURS, loadOrderStages, summarizeStages } from "../../../../lib/packing/stages"
import { intParam } from "../../../../lib/staff/http"

// GET /admin/staff/order-stages?late_hours=24
// The order-stage report for the packing and chasing roles (admin.read): how many open orders are awaiting payment,
// paid and not packed, packed and not shipped, shipped; and the late ones (paid, not shipped, waiting longer than
// `late_hours` since payment), longest wait first. Ids, order numbers, dates and counts only: no names, emails,
// addresses or amounts, so it can be read without reports.view (which would also show revenue).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const lateHours = intParam(req.query.late_hours, DEFAULT_LATE_HOURS, 1, 720)
  const { orders, truncated, shipped_count } = await loadOrderStages(dbOf(req.scope), { lateHours })
  res.json({ generated_at: new Date().toISOString(), late_hours: lateHours, truncated, ...summarizeStages(orders, shipped_count) })
}
