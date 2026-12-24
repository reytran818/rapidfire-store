import type { MedusaContainer } from "@medusajs/framework/types"
import { applyPromotionCaps } from "./pricing-rules/promotion-caps-step"
import { syncPaymentMethodPricing } from "./pricing-rules/payment-pricing-step"
import { settleShippingTier } from "./pricing-rules/shipping-tier"
import { settleStoreCredit } from "./loyalty/cart-credit"

// "Settling" a cart = bringing every amount that depends on the cart's own totals back in line
// after the cart changed, BEFORE Medusa refreshes the payment collection (so the payment amount,
// a crypto quote and the Cash App instructions all see the final price).
//
// Runs from the refresh hook (src/workflows/hooks/cart-settle.ts, after every item, address,
// shipping and promotion change) and from the payment-method and promotion-code routes.
//
// ORDER MATTERS and the list is shared between lanes (append your step, keep the order):
//  1. promotion caps       depends on the promotion adjustments Medusa just computed;
//  2. shipping tier        Medusa prices shipping before it updates promotions, so the tier can come from stale
//                          adjustments: re-price it once from the settled item_total (depends on step 1);
//  3. payment-method line  depends on item_total and shipping_total (never on credit lines);
//  4. (store credit)       depends on the total BEFORE store credit, so it comes last: rewards
//                          redemption appends its step here.
// Every step is idempotent and writes only the rows it owns (credit lines by `reference`).

export type CartSettleStep = {
  name: string
  run: (container: MedusaContainer, cartId: string) => Promise<void>
}

export const CART_SETTLE_STEPS: CartSettleStep[] = [
  { name: "promotion-caps", run: async (container, cartId) => void (await applyPromotionCaps(container, cartId)) },
  { name: "shipping-tier", run: async (container, cartId) => void (await settleShippingTier(container, cartId)) },
  { name: "payment-method-pricing", run: async (container, cartId) => void (await syncPaymentMethodPricing(container, cartId)) },
  // Rewards lane: lowers or removes store credit that no longer fits the cart (never raises it).
  { name: "store-credit", run: (container, cartId) => settleStoreCredit(container, cartId) },
]

export async function settleCart(container: MedusaContainer, cartId: string): Promise<void> {
  for (const step of CART_SETTLE_STEPS) {
    await step.run(container, cartId)
  }
}
