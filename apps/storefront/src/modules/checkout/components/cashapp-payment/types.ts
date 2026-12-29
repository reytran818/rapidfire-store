// Mirrors the backend's Cash App session data (src/modules/cashapp-payment/lib/session.ts)
// and the GET /store/cashapp/orders/:id view. Nothing here is staff data.

export type CashAppSessionData = {
  provider: "cashapp"
  session_id: string
  cashtag: string
  recipient_name?: string
  amount: string
  amount_cents: number
  currency_code: "usd"
  reference: string
  pay_url: string
  expires_at: string
  placed_at?: string
}

export type CashAppOrderView = {
  order_id: string | null
  status: "awaiting_payment" | "paid" | "canceled"
  reference: string | null
  cashtag: string | null
  recipient_name: string | null
  amount: string
  amount_cents: number
  currency_code: string
  pay_url: string | null
  pay_by: string | null
  /** What is left until `pay_by`, by the clock of the server at the moment of its answer. */
  pay_in_ms?: number | null
  reported: boolean
}
