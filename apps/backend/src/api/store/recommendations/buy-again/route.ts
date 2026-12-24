import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parseLimit, requireCustomerId, requireSalesChannelIds, setPrivateNoStore, setServerTiming } from "../../../../lib/recommendations/http"
import { buyAgain } from "../../../../lib/recommendations/service"

// GET /store/recommendations/buy-again?limit=
// Signed-in customers only. Products from the customer's own past orders
// (imported legacy orders included, orders cancelled before payment skipped),
// most recent and most frequent first, still published and in stock.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const startedAt = performance.now()
  const channels = requireSalesChannelIds(req)
  setPrivateNoStore(res)
  const customerId = await requireCustomerId(req, res)
  const body = await buyAgain(req.scope, customerId, parseLimit(req.query.limit), channels)
  setServerTiming(res, startedAt)
  res.json(body)
}
