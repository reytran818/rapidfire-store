import { createHmac, timingSafeEqual } from "crypto"
import { getAgeVerificationSecret } from "../age-verification"

// Bundle lines carry a custom unit price, so the shopper (who can write line item metadata and
// quantity through the store API) must not be able to forge or change one. Each line's `bundle`
// metadata is signed by the server with the line's identity, quantity and price; the completion
// guard (src/lib/deals/guard.ts) verifies it. Key: AGE_VERIFICATION_SECRET, falling back to JWT_SECRET
// (the same secret and fallback the 21+ record uses).

export type BundleLineClaim = {
  cart_id: string
  instance_id: string
  deal_id: string
  variation_index: number
  variant_id: string
  quantity: number
  unit_cents: number
  /** Units in the whole bundle and its total, so a removed line is detected. */
  bundle_units: number
  bundle_total_cents: number
  /** The deal's version when the bundle was priced (dealVersion). */
  deal_version: string
}

function payload(c: BundleLineClaim): string {
  return [
    "bundle-v2",
    c.cart_id,
    c.instance_id,
    c.deal_id,
    c.variation_index,
    c.variant_id,
    c.quantity,
    c.unit_cents,
    c.bundle_units,
    c.bundle_total_cents,
    c.deal_version,
  ].join("|")
}

export function signBundleLine(claim: BundleLineClaim, secret: string = getAgeVerificationSecret()): string {
  return createHmac("sha256", secret).update(payload(claim)).digest("hex")
}

export function verifyBundleLine(claim: BundleLineClaim, sig: unknown, secret: string = getAgeVerificationSecret()): boolean {
  if (typeof sig !== "string" || sig.length !== 64) {
    return false
  }
  const expected = Buffer.from(signBundleLine(claim, secret), "hex")
  const given = Buffer.from(sig, "hex")
  return given.length === expected.length && timingSafeEqual(given, expected)
}
