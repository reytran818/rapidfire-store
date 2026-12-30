import "server-only"

import { sdk } from "@lib/config"
import type { CartTip } from "@lib/util/cart-tip"

/**
 * GET /store/carts/:id/tip, from the Next server (the route handler /api/cart-tip). The backend prices the suggestion with
 * the store's own shipping rule; this only carries it. Any failure is null: no tip is shown rather than a doubtful one.
 */
export async function readCartTip(cartId: string): Promise<{ tip: CartTip | null; reach_cents: number | null }> {
  try {
    const body = await sdk.client.fetch<{ tip: CartTip | null; reach_cents?: number | null }>(`/store/carts/${encodeURIComponent(cartId)}/tip`, {
      method: "GET",
      cache: "no-store",
    })
    return { tip: body.tip ?? null, reach_cents: typeof body.reach_cents === "number" ? body.reach_cents : null }
  } catch {
    return { tip: null, reach_cents: null }
  }
}
