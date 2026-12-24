// States of an @octopay/medusa purchase record from which the plugin's
// completeBoundCart may still complete the cart: it transitions
// ["pending", "prepared"] -> "completed" (see lib/purchases.js in the plugin).
// "retired" means the hosted checkout was expired; "completed" is done; any
// other state is not ours to touch.
export const COMPLETABLE_PURCHASE_STATES = ["pending", "prepared"] as const

export function isCompletablePurchase(purchase: {
  state?: unknown
  facts?: { managed?: unknown } | null
}): boolean {
  return (
    (COMPLETABLE_PURCHASE_STATES as readonly unknown[]).includes(
      purchase.state
    ) && !purchase.facts?.managed
  )
}
