import { ShopperMessage } from "./action-result"

// Medusa's own inventory refusals (core-flows confirm-inventory, the inventory module's reservation checks) are not
// shopper wording and the module's texts name internal item and location ids. Same status, the store's plain wording,
// no numbers and no scarcity claim (the shared-pool guard's style).
export const OVER_STOCK_MESSAGE =
  "There’s less in stock than you selected. Reduce the quantity or remove an item."
const MEDUSA_STOCK_TEXT = [
  /^Some variant does not have the required inventory\.?$/i,
  /^Not enough stock available for item \S+ at location \S+\.?$/i,
  /^Item \S+ is not stocked at location \S+/i,
]
/** Medusa's answer (core-flows validate-cart-shipping-options) when the option is not offered for the cart's address. */
const DELIVERY_NOT_OFFERED = "That delivery option isn’t available here. Choose another option."
const shopperText = (text: string) => {
  if (MEDUSA_STOCK_TEXT.some((pattern) => pattern.test(text.trim()))) return OVER_STOCK_MESSAGE
  return /^Shipping Options are invalid for cart\.?$/i.test(text.trim()) ? DELIVERY_NOT_OFFERED : null
}

export default function medusaError(error: unknown): never {
  if (error instanceof ShopperMessage) throw error
  const failure = error as { status?: number; response?: { status: number; data?: { message?: string } | string } } | null
  const status = failure?.status ?? failure?.response?.status
  const data = failure?.response?.data
  const reason = typeof data === "string" ? data : data?.message
  const raw = error instanceof Error ? error.message : reason
  if (typeof status === "number" && status >= 400 && status < 500 && typeof raw === "string") {
    // Core errors can select fixed local copy. Never pass their text through.
    const text = shopperText(raw)
    if (text) throw Object.assign(new ShopperMessage(text), { status })
  }
  // Keep the original status and internal text for cart recovery and lock checks.
  if (error instanceof Error) throw error
  throw Object.assign(new Error("Request failed"), { status })
}
