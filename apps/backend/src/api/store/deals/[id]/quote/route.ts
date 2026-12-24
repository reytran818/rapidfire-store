import { MedusaError } from "@medusajs/framework/utils"
import type { MedusaStoreRequest, MedusaResponse } from "@medusajs/framework/http"
import { loadStoreContext } from "../../../../../lib/deals/catalog"
import { loadDeal, prepareBundle, variationOf } from "../../../../../lib/deals/bundle-service"
import type { QuoteBody } from "./validators"

// POST /store/deals/:id/quote { variation_index, selections }: what a COMPLETE pick would cost, computed by the
// same server code that prices the cart. An incomplete pick answers { complete: false, picked }.
export async function POST(req: MedusaStoreRequest<QuoteBody>, res: MedusaResponse) {
  const salesChannelIds = req.publishable_key_context?.sales_channel_ids
  if (!salesChannelIds?.length) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Publishable key must have a sales channel")
  }
  const body = req.validatedBody
  const deal = await loadDeal(req.scope, req.params.id)
  const variation = variationOf(deal, body.variation_index)
  const picked = body.selections.reduce((a, s) => a + s.quantity, 0)
  if (picked !== variation.total_units) {
    res.json({ complete: false, picked, total_units: variation.total_units })
    return
  }
  const ctx = await loadStoreContext(req.scope, { salesChannelId: salesChannelIds[0] })
  const bundle = await prepareBundle(req.scope, { deal, variationIndex: body.variation_index, selections: body.selections, ctx })
  res.json({
    complete: true,
    picked,
    total_units: variation.total_units,
    total_cents: bundle.total_cents,
    list_cents: bundle.list_cents,
    savings_cents: bundle.savings_cents,
  })
}
