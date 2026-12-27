import { MedusaError } from "@medusajs/framework/utils"
import { sessionLocksCart } from "../modules/crypto-payment/lib/cart-lock"

export const CRYPTO_PAYMENT_PROVIDER_ID = "pp_crypto_default"
export const CRYPTO_UNAVAILABLE_MESSAGE =
  "Crypto payments are not available. Please choose another payment method."

/** A deliberate owner opt-in only. Whitespace, alternate casing and truthy values stay off. */
export function isCryptoPaymentsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.CRYPTO_PAYMENTS_ENABLED === "true"
}

/** Admission for new sessions, quotes and payment-method selections. Existing transfers use their usual recovery path. */
export function assertCryptoPaymentsEnabled(providerId: string | null | undefined = CRYPTO_PAYMENT_PROVIDER_ID): void {
  if (providerId === CRYPTO_PAYMENT_PROVIDER_ID && !isCryptoPaymentsEnabled()) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, CRYPTO_UNAVAILABLE_MESSAGE, "shopper_refusal")
  }
}

type Session = {
  provider_id?: string | null
  status?: string | null
  data?: Record<string, unknown> | null
}
const PROCESSABLE = new Set(["pending", "requires_more", "authorized", "captured", "pending_authorization"])

export function assertCryptoCheckoutAllowed(cart: {
  completed_at?: unknown
  payment_collection?: { payment_sessions?: Array<Session | null> | null } | null
}, env: Record<string, string | undefined> = process.env): void {
  if (cart.completed_at || isCryptoPaymentsEnabled(env)) return
  const sessions = (cart.payment_collection?.payment_sessions ?? []).filter(
    (s): s is Session => !!s && PROCESSABLE.has(String(s.status))
  )
  // Native completion authorizes the first processable session. Never let an unused option refuse a card.
  if (sessions[0]?.provider_id !== CRYPTO_PAYMENT_PROVIDER_ID) return
  // Preserve the existing money-held boundary, including an authorization on another session of this cart.
  if (sessions.some((s) =>
    sessionLocksCart(s) || s.status === "authorized" || s.status === "captured")) return
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, CRYPTO_UNAVAILABLE_MESSAGE, "shopper_refusal")
}
