"use server"

import { revalidateTag } from "next/cache"
import { getAuthHeaders, getCacheTag, getCartId, setCartId } from "./cookies"
import { leavePaidCart } from "./paid-cart"
import { reorder, type ReorderOutcome } from "./recommendations"

/**
 * The backend says only that it does not find the cart. Most often it became an order, here with an answer that got lost or in another
 * browser. But it can also belong to the guest that the shopper was before a sign-in that could not take it along.
 */
const NOT_USED = "Your earlier cart could not be used. If you ordered it, the order is in your email. If not, please add its items again."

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
    if (left && !left.moved) return { ok: false, status: 503, message: "We couldn’t move your items. Check your cart." }
    result = await reorder(authHeaders, { orderId, cartId: (left && (await getCartId())) || null })
    if (left) result = { ...result, notice: left.notice }
    // Without a cart in the answer nothing could be added, and the browser keeps the one it has.
    else if (result.ok && result.cart_id) result = { ...result, notice: NOT_USED }
  }
  if (result.ok) {
    if (result.cart_id && result.cart_id !== currentCartId) {
      await setCartId(result.cart_id)
    }
    revalidateTag(await getCacheTag("carts"))
  }
  return result
}
