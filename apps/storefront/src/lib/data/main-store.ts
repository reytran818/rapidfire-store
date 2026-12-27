import { sdk } from "@lib/config"
import { ShopperMessage } from "@lib/util/action-result"
import { isLockContention } from "@lib/util/lock-contention"
import { getAuthHeaders, getCartId, getHandedOverCart } from "./cookies"

/**
 * Paying with Main Store. Rapid Fire is a sub-store: the cart goes to the main store, the shopper pays on its page, and the order is
 * placed there. The routes belong to the plugin @octopay/medusa of the backend, which decides everything; nothing here says "paid".
 * A plain module, not a file of server actions: none of this is for a browser to call.
 */
const ask = async <T>(path: string, cartId: string, signal?: AbortSignal) =>
  sdk.client.fetch<T>(path, { method: "POST", headers: { ...(await getAuthHeaders()) }, body: { cart_id: cartId }, cache: "no-store", signal })

/**
 * Whether the store is joined to its main store, so that Main Store can be offered. `null` when it is no sub-store at all, or when the
 * backend has no such plugin. `undefined` when the question got no answer.
 */
export async function mainStoreJoined(cartId: string): Promise<boolean | null | undefined> {
  const config = await sdk.client
    .fetch<{ forward?: { supported?: unknown } | null }>("/store/octocart/config", {
      query: { cart_id: cartId },
      headers: { ...(await getAuthHeaders()) },
      cache: "no-store",
    })
    // A backend without the plugin has no such route.
    .catch((error: { status?: number }) => (error?.status === 404 ? null : undefined))
  if (!config) return config
  return "forward" in config ? config.forward?.supported === true : null
}

const STATES = ["paid", "pending", "failed", "none"] as const
/**
 * `refused`: the plugin does not speak about this cart. It has no email yet, its customer is signed out, a guest's cart holds a deal, or the
 * plugin could not find out whose it is. `absent`: there is no plugin.
 */
export type HandOverState = (typeof STATES)[number] | "refused" | "absent"

/**
 * How the payment on the main store stands. `null` when there was no answer within `limit`, which says nothing about the payment. The
 * main store can be slow, and a press and the pages ask only to give a clear message early: before an order the backend makes sure of it
 * itself, and that takes up to 8 s for each page still open there. The page after the payment waits longer, for this answer is all it is for.
 */
export async function handOverState(cartId: string, limit = 2000): Promise<HandOverState | null> {
  try {
    const answer = await ask<{ state?: string }>("/store/forward-checkout/status", cartId, AbortSignal.timeout(limit))
    return STATES.find((state) => state === answer?.state) ?? null
  } catch (error) {
    // Another request of this cart or this customer is still running. That says nothing about the payment.
    if (isLockContention(error)) return null
    const { status } = error as { status?: number }
    return status === 409 ? "refused" : status === 404 ? "absent" : null
  }
}

/**
 * Whether the cart of this browser was paid on the main store, for a page that is about to show it: not everybody who paid comes back
 * to `/checkout/return`. Asked only for a cart that this browser handed over, and the page does not wait long for the answer. `null`
 * when none came: then it may be paid.
 */
export async function paidOnMainStore(): Promise<boolean | null> {
  const handedOver = await getHandedOverCart()
  if (!handedOver || handedOver.id !== (await getCartId())) return false
  const state = await handOverState(handedOver.id)
  return state && state === "paid"
}

/** Whether nobody is signed in, in the backend's own words: the cookie of a sign-in stays for days after it ran out. */
export async function isSignedOut(): Promise<boolean> {
  try {
    await sdk.client.fetch("/store/customers/me", {
      query: { fields: "id" },
      headers: { ...(await getAuthHeaders()) },
      cache: "no-store",
      signal: AbortSignal.timeout(2000),
    })
    return false
  } catch (error) {
    return (error as { status?: number }).status === 401
  }
}

/** Sends the cart to the main store and gives the address of the page where the shopper pays. */
export async function handOver(cartId: string): Promise<string> {
  const answer = await ask<{ object?: string; url?: string }>("/store/forward-checkout", cartId).catch((error: { status?: number }) => {
    // A refusal carries the backend's words for the shopper (its forward-guard.ts).
    if (error?.status && error.status < 500) throw error
    throw new ShopperMessage("Payment page didn’t open. Check your connection and try again.")
  })
  const url = answer?.object === "checkout_forward" && URL.canParse(answer.url ?? "") ? new URL(answer.url!) : null
  if (url?.protocol !== "https:" || url.username || url.password) {
    throw new ShopperMessage("This payment method is not available right now. Please choose another one.")
  }
  return url.href
}
