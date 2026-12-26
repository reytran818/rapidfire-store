import { sdk } from "@lib/config"
import type { HttpTypes } from "@medusajs/types"
import { getAuthHeaders, getCartId } from "./cookies"

const CART_FIELDS =
  "*items, *region, *items.product, *items.variant, *items.thumbnail, *items.metadata, +items.total, *promotions, +shipping_methods.name, *credit_lines"

/**
 * The shopper's cart as the backend keeps it, or null when there is none: no cart cookie, or the backend no longer has that cart
 * (404). Any other failure (timeout, server error, offline) throws: a cart that could not be read must never look empty, and must
 * never be replaced by a new one.
 *
 * It carries the payment that is open on the cart, and a Cash App one holds the cashtag and the link to pay, which belong to the
 * page of an order. So this stays on the server: whatever goes to a browser is read with `readCartOrMissing` or
 * `retrieveSettledCart` (./cart), which leave the payment out. A plain module, not a file of server actions: nothing here is for a
 * browser to call.
 */
export async function readOwnCart(fields: string = CART_FIELDS): Promise<HttpTypes.StoreCart | null> {
  const id = await getCartId()
  if (!id) return null
  try {
    const { cart } = await sdk.client.fetch<HttpTypes.StoreCartResponse>(`/store/carts/${id}`, {
      method: "GET",
      query: { fields },
      headers: { ...(await getAuthHeaders()) },
      cache: "no-store",
    })
    return cart
  } catch (error) {
    // True only for the backend's answer that the cart does not exist. Every other failure is not "missing".
    if ((error as { status?: unknown } | null)?.status === 404) return null
    throw error
  }
}
