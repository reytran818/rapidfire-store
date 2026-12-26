import { createHmac, timingSafeEqual } from "node:crypto"
import { MedusaError } from "@medusajs/framework/utils"

// The "I am 21 or older" tick at checkout, as POST /store/carts/:id/age-verification
// stores it in cart.metadata. No date of birth is asked or kept (owner decision
// 2026-12-25). Cart metadata is writable by anyone holding the cart id
// (POST /store/carts/:id), so the record is HMAC-signed with a server secret and
// bound to the cart id: a hand-written or copied record does not verify.
export type AgeVerification = {
  attested_at: string
  cart_id: string
  sig: string
}

// HMAC key for age records: AGE_VERIFICATION_SECRET, falling back to JWT_SECRET.
// Production should set a dedicated random value (see .env.template).
export function getAgeVerificationSecret(
  env: Record<string, string | undefined> = process.env
): string {
  const secret = env.AGE_VERIFICATION_SECRET || env.JWT_SECRET
  if (!secret) {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      "AGE_VERIFICATION_SECRET (or JWT_SECRET) is not set"
    )
  }
  return secret
}

// Signs exactly the fields the check relies on. The prefix keeps these
// signatures from being valid in any other HMAC context that shares the key.
// "v1" records held a date of birth; they no longer verify, so a cart that still
// carries one is asked for the tick again.
export function signAgeVerification(
  fields: { cart_id: string; attested_at: string },
  secret: string
): string {
  return createHmac("sha256", secret)
    .update(`age-verification:v2:${fields.cart_id}:${fields.attested_at}`)
    .digest("hex")
}

// The signed record for a shopper who ticked "I am 21 or older" on this cart.
export function createAgeVerification(
  cartId: string,
  now: Date = new Date(),
  secret: string = getAgeVerificationSecret()
): AgeVerification {
  const attested_at = now.toISOString()
  return {
    attested_at,
    cart_id: cartId,
    sig: signAgeVerification({ cart_id: cartId, attested_at }, secret),
  }
}

// Whether `metadata.age_verification` is a genuine record for THIS cart: valid
// signature, matching cart id.
export function hasValidAgeVerification(
  metadata: Record<string, unknown> | null | undefined,
  cartId: string,
  secret: string = getAgeVerificationSecret()
): boolean {
  const record = metadata?.age_verification as
    | Partial<AgeVerification>
    | undefined
  if (
    !record ||
    typeof record !== "object" ||
    typeof record.attested_at !== "string" ||
    typeof record.sig !== "string" ||
    !cartId ||
    record.cart_id !== cartId
  ) {
    return false
  }
  const expected = Buffer.from(
    signAgeVerification({ cart_id: cartId, attested_at: record.attested_at }, secret),
    "utf8"
  )
  const given = Buffer.from(record.sig, "utf8")
  return given.length === expected.length && timingSafeEqual(given, expected)
}
