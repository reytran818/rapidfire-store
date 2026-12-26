import { ADDED_SINCE } from "@lib/util/added-since"
import { checkMainStoreOrder } from "./cart"
import { paidOnMainStore } from "./main-store"

/**
 * For a writer that the backend refused. Null unless this browser still held a cart that is paid at Main Store, because its shopper did
 * not come back through `/checkout/return`. `moved`: by now it holds a new cart with what was added since, or none, so the writer can try
 * once more. `notice` is what that page would have said, for the shopper. Not `moved`: that did not work just now, or nobody could say
 * whether the cart is paid, and what was added since is still in it.
 */
export async function leavePaidCart(countryCode: string): Promise<{ moved: true; notice: string } | { moved: false } | null> {
  const paid = await paidOnMainStore()
  if (paid === false) return null
  const { state, added } = paid ? await checkMainStoreOrder(countryCode) : { state: null, added: undefined }
  if (state !== "paid" || added === "waiting") return { moved: false }
  return { moved: true, notice: ["Your earlier cart is paid and ordered. Check your email for the order.", added ? ADDED_SINCE[added] : ""].join(" ").trim() }
}
