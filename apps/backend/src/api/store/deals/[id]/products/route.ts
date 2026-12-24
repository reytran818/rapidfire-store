import type { MedusaStoreRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { loadStoreContext } from "../../../../../lib/deals/catalog"
import { listBuilderProducts, loadDeal } from "../../../../../lib/deals/bundle-service"
import { publicDeal } from "../../../../../lib/deals/public-view"

// GET /store/deals/:id/products?variation=0: products that can fill this bundle size, in stock, with
// today's price per unit and the most of one strain the bundle may hold.
export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  const salesChannelIds = req.publishable_key_context?.sales_channel_ids
  if (!salesChannelIds?.length) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Publishable key must have a sales channel")
  }
  const deal = await loadDeal(req.scope, req.params.id)
  const raw = req.query.variation
  const index = raw === undefined ? deal.default_variation_index : Number(raw)
  if (!Number.isInteger(index) || index < 0 || index >= deal.variations.length) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Unknown bundle size")
  }
  const ctx = await loadStoreContext(req.scope, { salesChannelId: salesChannelIds[0] })
  const products = await listBuilderProducts(req.scope, deal, index, ctx)
  res.json({ deal: publicDeal(deal), variation_index: index, products, count: products.length })
}
