import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { loadActiveDeals } from "../../../lib/deals/bundle-service"
import { publicDeal } from "../../../lib/deals/public-view"

// GET /store/deals: the active mix-and-match deals (drafts are invisible), in display order.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const deals = await loadActiveDeals(req.scope)
  res.json({ deals: deals.map(publicDeal), count: deals.length })
}
