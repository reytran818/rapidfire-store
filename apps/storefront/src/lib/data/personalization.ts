"use server"

import { revalidateTag } from "next/cache"
import { getAuthHeaders, getCacheTag, getCartId, setCartId } from "./cookies"
import { reorder, type ReorderOutcome } from "./recommendations"

/**
 * One-tap reorder (server action). Adds the still-available lines of one of
 * the signed-in customer's past orders to their current cart, then does what
 * `addToCart` does: revalidate the cart cache tag so every cart view refreshes,
 * and point the cart cookie at the cart the backend used or created.
 * See the header of ./recommendations.ts.
 */
export async function reorderAction(orderId: string): Promise<ReorderOutcome> {
  if (!orderId || typeof orderId !== "string") {
    return { ok: false, status: 400, message: "That order can't be reordered." }
  }
  const [authHeaders, currentCartId] = await Promise.all([
    getAuthHeaders(),
    getCartId(),
  ])
  let result = await reorder(authHeaders, { orderId, cartId: currentCartId })
  // A 404 with a cart id named may be a cart cookie that outlived its cart (the backend answers "Cart not found" for it,
  // every time). Ask once more with no cart: the backend then reuses the customer's open cart or creates one. A real
  // missing order answers 404 again and is reported as before.
  if (!result.ok && result.status === 404 && currentCartId) {
    result = await reorder(authHeaders, { orderId, cartId: null })
  }
  if (result.ok) {
    if (result.cart_id && result.cart_id !== currentCartId) {
      await setCartId(result.cart_id)
    }
    revalidateTag(await getCacheTag("carts"))
    revalidateTag(await getCacheTag("fulfillment"))
  }
  return result
}
