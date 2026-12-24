// Facts the codebase already knows and the content pages may state. Everything else is a placeholder.

/**
 * Standard Shipping price rules, as set up by apps/backend/src/scripts/setup-store.ts ($12.99 under $99, $3.99 from
 * $99, free from $149, on the item total after promotions). Staff can change shipping options in the Medusa admin;
 * if they do, update this mirror (owner-decisions "Shipping tiers"). The cart and checkout always show the real cost
 * before payment, which is what the pages tell the shopper to rely on.
 */
export const SHIPPING_TIERS = { standardFee: 12.99, reducedFrom: 99, reducedFee: 3.99, freeFrom: 149 } as const

export type PaymentKind = "card" | "crypto" | "cashapp"

/** Maps a Medusa payment provider id to the kind the content describes; anything else (test provider) is ignored. */
export const paymentKindOf = (providerId: string): PaymentKind | null => {
  if (providerId.startsWith("pp_octopay")) return "card"
  if (providerId.startsWith("pp_crypto")) return "crypto"
  if (providerId.startsWith("pp_cashapp")) return "cashapp"
  return null
}

export const usd = (n: number) => `$${n.toFixed(2)}`
