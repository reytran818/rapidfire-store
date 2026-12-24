import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { DEALS_MODULE } from "../../../../modules/deals"
import type DealsModuleService from "../../../../modules/deals/service"

// GET /admin/deals-fees/deals: every deal (draft and active), in display order.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const service = req.scope.resolve(DEALS_MODULE) as DealsModuleService
  const deals = await service.listDeals({}, { order: { sort_order: "ASC" }, take: 100 })
  res.json({ deals, count: deals.length })
}
