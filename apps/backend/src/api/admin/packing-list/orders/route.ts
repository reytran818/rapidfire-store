import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { pageFromQuery } from "../../../../lib/admin/paging"
import { dbOf } from "../../../../lib/inventory/settle"
import { loadPackableOrders } from "../../../../lib/packing/load"
import { methodOf } from "../../../../lib/reports/facts"

// GET /admin/packing-list/orders?limit=&offset=&paid_only=true   orders with something left to pack (oldest first), one page at a time
// (50 by default, max 200) with the total count, for selection.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { limit, offset } = pageFromQuery(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 200 })
  const paidOnly = req.query.paid_only === "true"
  const { orders, count } = await loadPackableOrders(dbOf(req.scope), { limit, offset, ...(paidOnly ? { paidOnly } : {}) })
  res.json({
    orders: orders.map((o) => ({ ...o, method: methodOf(o.provider_id, null, false), provider_id: undefined })),
    count,
    limit,
    offset,
  })
}
