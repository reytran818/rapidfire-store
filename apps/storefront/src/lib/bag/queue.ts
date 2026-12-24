"use client"

import { retrieveSettledCart, setBagQuantity as setQuantity } from "@lib/data/cart"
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
 */
export const setBagQuantity = (
  input: Parameters<typeof setQuantity>[0],
  onResult?: (result: Awaited<ReturnType<typeof setQuantity>>) => void
) => cartSettlement.mutate(() => setQuantity(input), { onResult })
