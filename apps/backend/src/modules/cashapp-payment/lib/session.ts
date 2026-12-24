import { centsToDecimal } from "./amount"

/**
 * What a Cash App payment session (and the payment created from it) carries.
 * Everything here is shown to the customer, so it never holds staff data.
 * The provider always returns EVERY key of this shape (null when not set), so
 * on the first session write each server-owned key overwrites anything a
 * client sent under the same name. Medusa merges the client's create-session
 * `data` with ours ({ ...client, ...provider }), so keys outside this shape can
 * survive in the stored data: nothing may read them (order-view.ts and the
 * views only read the keys below).
 */
export type CashAppSessionData = {
  provider: "cashapp"
  session_id: string
  /** Store cashtag without "$". */
  cashtag: string
  /** Display name of the receiving account, or null. */
  recipient_name: string | null
  /** Exact amount to send, decimal string in major units ("54.98"). */
  amount: string
  amount_cents: number
  currency_code: "usd"
  /** Short code the customer types into the Cash App note ("RF-7K2Q"). */
  reference: string
  /** https://cash.app/$cashtag/amount */
  pay_url: string
  /** When an unpaid order is cancelled (set again when the order is placed). */
  expires_at: string
  /** Set when the order was placed (session authorized), else null. Not a payment confirmation. */
  placed_at: string | null
}

export const CASHAPP_PROVIDER_IDENTIFIER = "cashapp"
// Medusa registers provider "cashapp" with id "default" as pp_cashapp_default.
export const CASHAPP_PROVIDER_ID = "pp_cashapp_default"

export function isCashAppProviderId(providerId: unknown): boolean {
  return typeof providerId === "string" && providerId.startsWith("pp_cashapp_")
}

/** Cash App's web payment link: opens the app with the recipient and amount filled in. */
export function buildPayUrl(cashtag: string, amountCents: number): string {
  return `https://cash.app/$${encodeURIComponent(cashtag)}/${centsToDecimal(amountCents)}`
}

export function addHours(from: Date, hours: number): Date {
  return new Date(from.getTime() + hours * 60 * 60 * 1000)
}

export function buildSessionData(input: {
  sessionId: string
  cashtag: string
  recipientName?: string
  amountCents: number
  reference: string
  expiresAt: Date
  placedAt?: Date
}): CashAppSessionData {
  return {
    provider: "cashapp",
    session_id: input.sessionId,
    cashtag: input.cashtag,
    recipient_name: input.recipientName || null,
    amount: centsToDecimal(input.amountCents),
    amount_cents: input.amountCents,
    currency_code: "usd",
    reference: input.reference,
    pay_url: buildPayUrl(input.cashtag, input.amountCents),
    expires_at: input.expiresAt.toISOString(),
    placed_at: input.placedAt ? input.placedAt.toISOString() : null,
  }
}

/** Every key the provider owns in session data (all emitted on every write). */
export const CASHAPP_SESSION_KEYS: ReadonlyArray<keyof CashAppSessionData> = [
  "provider",
  "session_id",
  "cashtag",
  "recipient_name",
  "amount",
  "amount_cents",
  "currency_code",
  "reference",
  "pay_url",
  "expires_at",
  "placed_at",
]
