import { stored } from "../shop-settings/snapshot"
import { amountToCents } from "./money"

// The minimum order (dollars of items before shipping and before discount codes). ONE number for what the cart and checkout
// show (the storefront reads it from GET /store/shop-info) and what the server enforces here: stored value (Admin > Shop
// settings), else the server variable the shop used before (ORDER_MINIMUM or NEXT_PUBLIC_ORDER_MINIMUM), else 0 = off.
// Until this setting existed only the browser held a cart back; the server accepted any total.

export function orderMinimumDollars(env: Record<string, string | undefined> = process.env): number {
  // Only the real process environment is overlaid with the stored value: a caller that passes its own env gets exactly that env.
  const own = env === process.env ? stored<number>("orders.minimum_order") : undefined
  if (own !== undefined) return own
  const raw = Number(env.ORDER_MINIMUM ?? env.NEXT_PUBLIC_ORDER_MINIMUM ?? 0)
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) / 100 : 0
}

export const orderMinimumMessage = (minimumCents: number) =>
  `The minimum order is $${(minimumCents / 100).toFixed(2)} before shipping. Please add items to your cart.`

/** The refusal text, or null when the cart meets the minimum, there is none, or the subtotal is unknown. */
export function orderMinimumProblem(itemSubtotal: unknown, minimumDollars: number): string | null {
  if (!(minimumDollars > 0) || itemSubtotal === undefined || itemSubtotal === null) return null
  const minimumCents = Math.round(minimumDollars * 100)
  return amountToCents(itemSubtotal) < minimumCents ? orderMinimumMessage(minimumCents) : null
}
