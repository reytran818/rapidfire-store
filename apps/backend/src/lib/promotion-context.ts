import type { MedusaContainer } from "@medusajs/framework/types"
import { FIRST_ORDER_CONTEXT_KEY } from "./pricing-rules/first-order"
import { isFirstOrderForBuyer } from "./pricing-rules/first-order-store"
import { loadDealsFeesSettings } from "./pricing-rules/settings-store"

// Medusa allows ONE handler on updateCartPromotionsWorkflow's setPromotionContext hook
// (src/workflows/hooks/cart-settle.ts). Server-computed facts that a promotion rule may test are
// added here, one provider each; the results are merged. Append yours; never register a second hook.

export type PromotionContextCart = {
  id: string
  email?: string | null
  customer_id?: string | null
  customer?: { id?: string | null } | null
}

export type PromotionContextProvider = (
  container: MedusaContainer,
  cart: PromotionContextCart
) => Promise<Record<string, unknown>>

/** `rf_first_order`: "true" while the buyer has no non-cancelled order (read by the first-order shipping promotion). */
const firstOrderContext: PromotionContextProvider = async (container, cart) => {
  const settings = await loadDealsFeesSettings(container)
  if (!settings.first_order_free_shipping_enabled) {
    return {}
  }
  const first = await isFirstOrderForBuyer(container, {
    customerId: cart.customer_id ?? cart.customer?.id ?? null,
    email: cart.email,
  })
  return { [FIRST_ORDER_CONTEXT_KEY]: first ? "true" : "false" }
}

export const PROMOTION_CONTEXT_PROVIDERS: PromotionContextProvider[] = [firstOrderContext]

export async function buildPromotionContext(
  container: MedusaContainer,
  cart: PromotionContextCart
): Promise<Record<string, unknown>> {
  const merged: Record<string, unknown> = {}
  for (const provider of PROMOTION_CONTEXT_PROVIDERS) {
    Object.assign(merged, await provider(container, cart))
  }
  return merged
}
