import type { HttpTypes } from "@medusajs/types"

/**
 * Whether the cart carries the shopper's own "I am 21 or older" (POST /store/carts/:id/age-verification). Only good for drawing the
 * tick: whether the record is genuine is for the backend to say, which refuses an order without one. It also refuses a record of
 * before 2026-12-25, which held a date of birth, so the box stands empty on a cart with one of those.
 */
export const isCartAgeVerified = (cart: HttpTypes.StoreCart | null | undefined): boolean => {
  const record = cart?.metadata?.age_verification as { attested_at?: unknown; dob?: unknown } | null | undefined
  return typeof record?.attested_at === "string" && record.dob === undefined
}
