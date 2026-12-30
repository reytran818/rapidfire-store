import type { CartTip } from "@lib/util/cart-tip"

/**
 * The cart tip, read from the browser through the route handler /api/cart-tip. NOT a server action: those run one after
 * another and would queue in front of cart writes. Any failure is null: no tip is shown rather than a doubtful one.
 */
export const CART_TIP_TIMEOUT_MS = 8000

export type CartTipAnswer = { tip: CartTip | null; reach: number | null }
const UNKNOWN: CartTipAnswer = { tip: null, reach: null }

export async function getCartTip(cartId: string): Promise<CartTipAnswer> {
  // A read that never answers must not leave a slot reserved for ever: after the limit there is simply no tip.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CART_TIP_TIMEOUT_MS)
  try {
    const response = await fetch(`/api/cart-tip?cartId=${encodeURIComponent(cartId)}`, { cache: "no-store", credentials: "same-origin", signal: controller.signal })
    if (!response.ok) return UNKNOWN
    const body = (await response.json()) as { tip?: CartTip | null; reach_cents?: unknown }
    const reach = typeof body.reach_cents === "number" && Number.isFinite(body.reach_cents) && body.reach_cents >= 0 ? body.reach_cents : null
    return { tip: body.tip ?? null, reach }
  } catch {
    return UNKNOWN
  } finally {
    clearTimeout(timer)
  }
}
