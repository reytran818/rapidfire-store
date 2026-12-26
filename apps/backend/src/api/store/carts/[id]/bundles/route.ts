import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { addBundleToCart } from "../../../../../lib/deals/bundle-service"
import { endHandOver } from "../../../../../lib/octopay/hand-over"
import type { AddBundleBody } from "./validators"

// POST /store/carts/:id/bundles { deal_id, variation_index, selections }
// The only way a bundle gets into a bag: the server re-validates the pick (category, size, stock, per-strain
// limit, exact unit count), prices it, signs every line and adds the lines with their bundle price. The
// completion guard refuses any custom-priced line that is not one of these.
export async function POST(req: MedusaRequest<AddBundleBody>, res: MedusaResponse) {
  const body = req.validatedBody
  const keyContext = (req as unknown as { publishable_key_context?: { sales_channel_ids?: string[] } }).publishable_key_context
  const bundle = await addBundleToCart(
    req.scope,
    {
      cartId: req.params.id,
      dealId: body.deal_id,
      variationIndex: body.variation_index,
      selections: body.selections,
      salesChannelId: keyContext?.sales_channel_ids?.[0] ?? null,
    },
    // With a deal in it, Main Store says nothing more about a guest's cart, not even that it is paid. So a payment that is open there
    // ends first, and a paid cart takes no deal. A pick that is refused anyway ends none.
    () => endHandOver(req.scope, req.params.id)
  )
  res.status(201).json({ bundle })
}
