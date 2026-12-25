"use client"

import { type BagChangeResult, retrieveSettledCart, setBagQuantity as setQuantity } from "@lib/data/cart"
import type { HttpTypes } from "@medusajs/types"
import { createCartSettlement } from "./settlement"

export { CartWriteCancelled } from "./settlement"

// The one cart write queue and the quantity writer. Catalog routes (product cards, the bag) import only this module, not
// lib/bag/actions: every server action a client module imports ships with it, so importing the full writer list would
// put the checkout, deals, rewards, transfer and referral action stubs on every catalog page.
export const cartSettlement = createCartSettlement(() => retrieveSettledCart())

export const track = <Args extends unknown[], Result>(action: (...args: Args) => Promise<Result>) =>
  (...args: Args) => cartSettlement.mutate(() => action(...args))

/**
 * `onResult` receives the action's own answer before the reconciliation read is awaited, so a definite refusal can
 * roll the shown quantity back at once. Writes stay serialized in the one queue. A write queued for a cart that was
 * replaced before it could start is never sent: it rejects with `CartWriteCancelled`.
 *
 * `count` belongs to a change made before the page knew the cart. The cart is read first, in the same turn of the queue, and
 * `count` answers with the whole quantity to send for it (null: nothing is left to change). A quantity is never sent as "so
 * many more", so an answer that got lost cannot make anybody count it twice. When that first read fails, nothing was sent.
 */
export const setBagQuantity = (
  input: Parameters<typeof setQuantity>[0],
  onResult?: (result: BagChangeResult) => void,
  count?: (cart: HttpTypes.StoreCart | null) => number | null
) =>
  cartSettlement.mutate(async (): Promise<BagChangeResult> => {
    if (!count) return setQuantity(input)
    const cart = await retrieveSettledCart().catch(() => undefined)
    if (cart === undefined) return { ok: false, outcome: "refused", message: "" }
    const quantity = count(cart)
    return quantity === null ? { ok: true } : setQuantity({ ...input, cartId: cart && cart.id, quantity })
  }, { onResult })
