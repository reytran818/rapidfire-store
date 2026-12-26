"use server"

import { revalidateTag } from "next/cache"
import { getAuthHeaders, getCacheTag, getCartId, setCartId } from "./cookies"
import { leavePaidCart } from "./paid-cart"
import { reorder, type ReorderOutcome } from "./recommendations"

/** Most often it became an order and the answer to the press got lost. In another browser something may have been added to it since. */
const CLOSED = "Your earlier cart is closed. It may have been ordered already, so check your email before you add anything from it again."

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
  // missing order answers 404 again and is reported as before. The backend says the same about a cart that was paid at Main Store: what was
  // added to that one since goes first, and the order goes to the same cart.
  if (!result.ok && result.status === 404 && currentCartId) {
    const left = await leavePaidCart(process.env.NEXT_PUBLIC_DEFAULT_REGION || "us")
    if (left && !left.moved) return { ok: false, status: 503, message: "Could not reorder" }
    result = await reorder(authHeaders, { orderId, cartId: (left && (await getCartId())) || null })
    if (left) result = { ...result, notice: left.notice }
    // Without a cart in the answer nothing could be added, and the browser keeps the one it has.
    else if (result.ok && result.cart_id) result = { ...result, notice: CLOSED }
  }
  if (result.ok) {
    if (result.cart_id && result.cart_id !== currentCartId) {
      await setCartId(result.cart_id)
    }
    revalidateTag(await getCacheTag("carts"))
  }
  return result
}
