import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { loadContentFeed } from "../../../../../lib/content-feed/load"

// GET /admin/content/products/:product_id   (read-only; a published product only)
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const page = await loadContentFeed(req.scope, { productId: req.params.product_id, offset: 0, limit: 1 })
  const item = page.items[0]
  if (!item) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Published product not found")
  res.json({ product: item })
}
