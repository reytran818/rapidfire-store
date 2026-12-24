// Shape of the data the backend crypto payment provider keeps on a payment
// session (apps/backend/src/modules/crypto-payment/lib/session.ts).

export type CryptoTx = {
  hash: string
  chain: string
  status: "pending" | "confirmed"
  confirmations: number
  required: number
  received: string
}

export type CryptoSessionData = {
  session_id?: string
  chain: string
  token: string
  symbol: string
  decimals: number
  address: string
  contract_address: string | null
  /** Exact amount in the token's smallest unit. */
  amount: string
  /** Same amount as a decimal string, e.g. "29.99". */
  amount_display: string
  /** The per-quote extra digits inside `amount`, in the token's smallest unit. */
  dust?: string
  /** `dust` as a decimal string, e.g. "0.004217". Its digits end `amount_display`. */
  dust_display?: string
  /** Customer-facing instructions for this chain and token. Show before sending. */
  payment_notes?: string[]
  amount_usd_cents: string
  price_usd: string | null
  required_confirmations: number
  quoted_at: string
  expires_at: string
  payment_uri: string
  explorer_tx_url: string
  tx: CryptoTx | null
  verification: { signature: string; verified_at: string } | null
}

export type CryptoOption = {
  chain: string
  chain_label: string
  token: string
  symbol: string
  decimals: number
  testnet: boolean
}

export type SubmitState =
  | "confirmed"
  | "pending_confirmation"
  | "awaiting"
  | "rejected"
  | "duplicate"
  | "expired"
  | "invalid"
  | "already_verified"
  | "unavailable"

/** Reasons the backend rejects a submitted transaction. */
export type RejectCode =
  | "tx_failed"
  | "wrong_recipient"
  | "amount_mismatch"
  | "before_quote"
  | "after_expiry"

export type SubmitResponse = {
  state: SubmitState
  message?: string
  code?: RejectCode | string
  payment_session: { id: string; data: CryptoSessionData }
}
