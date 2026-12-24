import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { ALSO_BOUGHT_DEFAULT_LIMIT } from "../../../../lib/recommendations/config"
import { isValidId, parseLimit, requireSalesChannelIds, setPublicCache, setServerTiming } from "../../../../lib/recommendations/http"
import { alsoBought } from "../../../../lib/recommendations/service"

// GET /store/recommendations/also-bought?product_id=&limit=
// Public within the validated key channels, with uncached live card facts.
// Aggregates only: pairs need >= 2 paid orders from
// >= 2 customers, and no counts, orders or customers are in the response.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const startedAt = performance.now()
  const channels = requireSalesChannelIds(req)
  const productId = req.query.product_id
  if (!isValidId(productId)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "product_id is required")
  }
  const body = await alsoBought(req.scope, productId, parseLimit(req.query.limit, ALSO_BOUGHT_DEFAULT_LIMIT), channels)
  setPublicCache(res)
  setServerTiming(res, startedAt)
  res.json(body)
}
