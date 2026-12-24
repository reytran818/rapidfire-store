import { createHmac, timingSafeEqual } from "node:crypto"
import { MedusaError } from "@medusajs/framework/utils"

export const MINIMUM_AGE = 21
export const AGE_TIME_ZONE = "America/Los_Angeles"

// What POST /store/carts/:id/age-verification stores in cart.metadata. Cart
// metadata is writable by anyone holding the cart id (POST /store/carts/:id),
// so the record is HMAC-signed with a server secret and bound to the cart id:
// a hand-written or copied record does not verify.
export type AgeVerification = {
  dob: string
  attested_at: string
  cart_id: string
  sig: string
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

// Today's calendar date (YYYY-MM-DD) in the store's time zone.
export function todayInStoreTimeZone(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: AGE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now)
}

// True for a real calendar date written as YYYY-MM-DD.
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") {
    return false
  }
  const match = DATE_PATTERN.exec(value)
  if (!match) {
    return false
  }
  const [year, month, day] = [match[1], match[2], match[3]].map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

// True when someone born on `dob` is at least 21 on `today` (both YYYY-MM-DD).
// The 21st birthday counts: the cutoff is today minus 21 years, and ISO dates
// compare correctly as strings.
export function isOldEnough(dob: string, today: string): boolean {
  if (!isCalendarDate(dob) || !isCalendarDate(today) || dob > today) {
    return false
  }
  const cutoff = `${Number(today.slice(0, 4)) - MINIMUM_AGE}${today.slice(4)}`
  return dob <= cutoff
}

// Rejects a date of birth that is malformed, in the future or under 21.
export function assertLegalAge(dob: string, now: Date = new Date()): void {
  if (!isCalendarDate(dob)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "date_of_birth must be a valid date in YYYY-MM-DD format"
    )
  }
  if (!isOldEnough(dob, todayInStoreTimeZone(now))) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      `You must be ${MINIMUM_AGE} or older to buy`
    )
  }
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

// Signs exactly the fields the check relies on. The "v1" prefix keeps these
// signatures from being valid in any other HMAC context that shares the key.
export function signAgeVerification(
  fields: { cart_id: string; dob: string; attested_at: string },
  secret: string
): string {
  return createHmac("sha256", secret)
    .update(
      `age-verification:v1:${fields.cart_id}:${fields.dob}:${fields.attested_at}`
    )
    .digest("hex")
}

// Builds the signed record for a date of birth that already passed
// assertLegalAge.
export function createAgeVerification(
  cartId: string,
  dob: string,
  now: Date = new Date(),
  secret: string = getAgeVerificationSecret()
): AgeVerification {
  const attested_at = now.toISOString()
  return {
    dob,
    attested_at,
    cart_id: cartId,
    sig: signAgeVerification({ cart_id: cartId, dob, attested_at }, secret),
  }
}

// Whether `metadata.age_verification` is a genuine record for THIS cart (valid
// signature, matching cart id) and its holder is still 21+ today in the
// store's time zone.
export function hasValidAgeVerification(
  metadata: Record<string, unknown> | null | undefined,
  cartId: string,
  now: Date = new Date(),
  secret: string = getAgeVerificationSecret()
): boolean {
  const record = metadata?.age_verification as
    | Partial<AgeVerification>
    | undefined
  if (
    !record ||
    typeof record !== "object" ||
    typeof record.dob !== "string" ||
    typeof record.attested_at !== "string" ||
    typeof record.cart_id !== "string" ||
    typeof record.sig !== "string" ||
    Number.isNaN(Date.parse(record.attested_at))
  ) {
    return false
  }
  if (!cartId || record.cart_id !== cartId) {
    return false
  }
  const expected = Buffer.from(
    signAgeVerification(
      { cart_id: record.cart_id, dob: record.dob, attested_at: record.attested_at },
      secret
    ),
    "utf8"
  )
  const given = Buffer.from(record.sig, "utf8")
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return false
  }
  return isOldEnough(record.dob, todayInStoreTimeZone(now))
}
