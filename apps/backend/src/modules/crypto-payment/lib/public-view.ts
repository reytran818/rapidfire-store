import type { CryptoSessionData } from "./session"

/** Quote fields a customer needs to pay, copied as they are. */
const QUOTE_FIELDS = [
  "chain",
  "token",
  "symbol",
  "decimals",
  "address",
  "contract_address",
  "amount",
  "amount_display",
  "dust",
  "dust_display",
  "amount_usd_cents",
  "price_usd",
  "required_confirmations",
  "quoted_at",
  "expires_at",
  "not_after",
  "payment_uri",
  "explorer_tx_url",
  "payment_notes",
] as const

const TX_FIELDS = ["hash", "chain", "status", "confirmations", "required", "received", "block_time"] as const
const PENDING_FIELDS = ["hash", "chain", "submitted_at"] as const

function pick(source: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!source || typeof source !== "object") {
    return null
  }
  const out: Record<string, unknown> = {}
  for (const key of keys) {
    if (key in source) {
      out[key] = (source as Record<string, unknown>)[key]
    }
  }
  return out
}

export type PublicCryptoSessionData = Partial<
  Pick<CryptoSessionData, (typeof QUOTE_FIELDS)[number]>
> & {
  tx: Record<string, unknown> | null
  pending_tx: Record<string, unknown> | null
  /** Present once the payment is verified; the signature itself is not exposed. */
  verification: { verified_at: string } | null
}

/**
 * The allow-list of session data the custom crypto store routes return. Any
 * other key (client-supplied extras, future internal fields) is dropped.
 */
export function publicSessionData(data: unknown): PublicCryptoSessionData {
  const d = (data ?? {}) as Partial<CryptoSessionData>
  const verifiedAt =
    d.verification && typeof d.verification.verified_at === "string"
      ? d.verification.verified_at
      : null
  return {
    ...(pick(d, QUOTE_FIELDS) as Partial<CryptoSessionData>),
    tx: pick(d.tx, TX_FIELDS),
    pending_tx: pick(d.pending_tx, PENDING_FIELDS),
    verification: d.verification ? { verified_at: verifiedAt ?? "" } : null,
  }
}
