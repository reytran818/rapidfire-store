import { createHmac, timingSafeEqual } from "crypto"

export type VerificationClaim = {
  session_id: string
  chain: string
  token: string
  address: string
  amount: string
  tx_hash: string
}

function canonical(claim: VerificationClaim): string {
  return [
    "crypto-payment-v1",
    claim.session_id,
    claim.chain,
    claim.token,
    claim.address.toLowerCase(),
    claim.amount,
    claim.tx_hash.toLowerCase(),
    "confirmed",
  ].join("|")
}

/**
 * Payment session data is merged with whatever the client sent when the session
 * was created, so a "verified" flag inside it cannot be trusted by itself.
 * authorizePayment only accepts a verification that carries a valid HMAC.
 */
export function signVerification(secret: string, claim: VerificationClaim): string {
  return createHmac("sha256", secret).update(canonical(claim)).digest("hex")
}

export function isValidVerification(
  secret: string | undefined,
  claim: VerificationClaim,
  signature: unknown
): boolean {
  if (!secret || typeof signature !== "string" || signature.length !== 64) {
    return false
  }
  const expected = Buffer.from(signVerification(secret, claim), "hex")
  let given: Buffer
  try {
    given = Buffer.from(signature, "hex")
  } catch {
    return false
  }
  return given.length === expected.length && timingSafeEqual(given, expected)
}
