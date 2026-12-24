import { HttpTypes } from "@medusajs/types"

/**
 * Reads the age attestation the backend stored on the cart, if the cart was
 * retrieved with its metadata. The backend contract is
 * POST /store/carts/:id/age-verification; where it records the result is the
 * backend lane's choice, so this accepts the plausible shapes. The storefront
 * also keeps a per-cart cookie (see verifyCartAge) as a fallback.
 */
export function isCartAgeVerified(cart: HttpTypes.StoreCart | null): boolean {
  const metadata = (cart?.metadata ?? {}) as Record<string, unknown>

  if (metadata.age_verified === true || metadata.age_verified === "true") {
    return true
  }

  if (typeof metadata.age_verified_at === "string" && metadata.age_verified_at) {
    return true
  }

  const nested = metadata.age_verification ?? metadata.age_attestation

  if (nested && typeof nested === "object") {
    const record = nested as Record<string, unknown>
    return (
      record.verified === true ||
      record.attested === true ||
      typeof record.verified_at === "string" ||
      typeof record.attested_at === "string"
    )
  }

  return nested === true
}

/** Today in the visitor's local calendar as YYYY-MM-DD, for the date input max. */
export function todayIsoDate(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0")
  const day = String(now.getDate()).padStart(2, "0")
  return `${now.getFullYear()}-${month}-${day}`
}
