import { StepResponse } from "@medusajs/framework/workflows-sdk"
import { refreshCartItemsWorkflow, updateCartPromotionsWorkflow } from "@medusajs/medusa/core-flows"
import { settleCart } from "../../lib/cart-settle"
import { buildPromotionContext } from "../../lib/promotion-context"

// The ONLY handlers on these two hooks (Medusa allows one per hook); extend the lists they call:
//  - src/lib/cart-settle.ts       amounts that depend on the cart's own totals (promotion caps, the
//                                 crypto discount / Cash App fee credit line, store credit)
//  - src/lib/promotion-context.ts server-computed facts a promotion rule may test (first order)

// After every cart change (items, address, shipping, promotions) Medusa refreshes the cart and then
// the payment collection. This runs between the two, so the payment amount, a crypto quote and the
// Cash App instructions are built from the final price.
refreshCartItemsWorkflow.hooks.beforeRefreshingPaymentCollection(async ({ input }, { container }) => {
  await settleCart(container, (input as unknown as { cart_id: string }).cart_id)
  return new StepResponse(undefined)
})

// Facts for promotion rules, from the server only (never the cart's buyer-writable fields).
updateCartPromotionsWorkflow.hooks.setPromotionContext(async ({ cart }, { container }) => {
  const context = await buildPromotionContext(container, cart as Parameters<typeof buildPromotionContext>[1])
  return new StepResponse(context)
})
