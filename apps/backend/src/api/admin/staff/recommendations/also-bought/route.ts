import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { ALSO_BOUGHT_DEFAULT_LIMIT } from "../../../../../lib/recommendations/config"
import { isValidId, parseLimit } from "../../../../../lib/recommendations/http"
import { alsoBought } from "../../../../../lib/recommendations/service"

// Admin-auth alias for the existing live price and sellability rail. No publishable key hand-off.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const productId = req.query.product_id
  if (!isValidId(productId)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "product_id is required")
  }
  const body = await alsoBought(req.scope, productId, parseLimit(req.query.limit, ALSO_BOUGHT_DEFAULT_LIMIT))
  res.setHeader("Cache-Control", "private, no-store")
  res.json(body)
}
