// The parts of the cashAppLedger module service other code relies on. Kept as
// a narrow structural type so pure code and tests do not need the service.

export type CashAppPaymentStatus = "pending" | "placed" | "captured" | "canceled"

export type CashAppAdmissionAttempt = { workflow_id: string; transaction_id: string }

export type CashAppCheckoutAdmission = {
  cart_id: string
  token: string
  workflow_id: string | null
  transaction_id: string | null
  previous_attempts?: CashAppAdmissionAttempt[]
  /** Positively observed terminal executions, retained beyond native workflow retention. */
  settled_attempts?: CashAppAdmissionAttempt[]
}

export type CashAppPaymentRecord = {
  id: string
  reference: string
  payment_collection_id: string | null
  payment_session_id: string | null
  payment_id: string | null
  order_id: string | null
  cashtag: string
  amount_cents: number
  currency_code: string
  status: CashAppPaymentStatus
  expires_at: Date | string
  placed_at: Date | string | null
  customer_reported_name: string | null
  customer_reported_at: Date | string | null
  customer_report_count: number
  report_grace_denied?: boolean | null
  buyer_email_digest?: string | null
  customer_id?: string | null
  client_ip_digest?: string | null
  checkout_admission?: CashAppCheckoutAdmission | null
  captured_at: Date | string | null
  captured_by: string | null
  capture_id: string | null
  cashapp_txn_id: string | null
  staff_note: string | null
  canceled_at: Date | string | null
  canceled_by: string | null
  cancel_reason: string | null
  created_at?: Date | string
}

export type CashAppPaymentEventRecord = {
  id: string
  cashapp_payment_id: string
  action: string
  actor_type: "customer" | "staff" | "system"
  actor_id: string | null
  details: Record<string, unknown> | null
  created_at?: Date | string
}

type Filters = Record<string, unknown>
type ListConfig = { take?: number; skip?: number; order?: Record<string, "ASC" | "DESC">; select?: string[] }

export type CashAppAdmissionStore = Pick<CashAppLedger, "listCashAppPayments" | "updateCashAppPayments">

export type CashAppLedger = {
  withCashAppAdmissionLock?<T>(work: (store: CashAppAdmissionStore) => Promise<T>): Promise<T>
  listCashAppPayments(filters?: Filters, config?: ListConfig): Promise<CashAppPaymentRecord[]>
  createCashAppPayments(data: Partial<CashAppPaymentRecord>): Promise<CashAppPaymentRecord>
  updateCashAppPayments(
    data: Partial<CashAppPaymentRecord> & { id: string }
  ): Promise<CashAppPaymentRecord>
  listCashAppPaymentEvents(
    filters?: Filters,
    config?: ListConfig
  ): Promise<CashAppPaymentEventRecord[]>
  createCashAppPaymentEvents(
    data: Omit<Partial<CashAppPaymentEventRecord>, "id"> | Array<Omit<Partial<CashAppPaymentEventRecord>, "id">>
  ): Promise<CashAppPaymentEventRecord | CashAppPaymentEventRecord[]>
}
