// Sales reporting. Money is integer cents everywhere in this folder; the
// database's decimal dollars are converted once, in facts.ts.

export type PayMethod = "cash_app" | "crypto" | "card" | "other"

export const METHOD_LABELS: Record<PayMethod, string> = {
  cash_app: "Cash App",
  crypto: "Crypto",
  card: "Card",
  other: "Other / unknown",
}

/** One capture or refund of an order, booked on its own Los Angeles day. */
export type MoneyEvent = {
  /** ISO time of the capture or refund. */
  at: string
  /** America/Los_Angeles calendar day of `at`, YYYY-MM-DD. */
  day: string
  cents: number
}

export type RefundState = "none" | "partial" | "full"

/** placed = by the day the order was placed (default); cash = captures and refunds on their own day. */
export type Basis = "placed" | "cash"

export type OrderFact = {
  id: string
  /** Number shown to staff and customers. */
  number: string
  /** ISO time the order was placed. */
  placed_at: string
  /** America/Los_Angeles calendar day of placed_at, YYYY-MM-DD. */
  day: string
  status: string
  paid: boolean
  total_cents: number
  refunded_cents: number
  /** Last capture time (imported orders: the old app's paid time), null when nothing was captured. */
  captured_at: string | null
  /** Latest refund time, null when nothing was refunded. */
  refunded_at: string | null
  captures: MoneyEvent[]
  refunds: MoneyEvent[]
  /** Imported order marked refunded without an amount: refunded_cents is then the whole total (as before) and the row is flagged. */
  refund_unknown: boolean
  refund_state: RefundState
  /** Money split (tax-inclusive prices). Items and shipping are after promotions; credit lines are positive cents. */
  items_cents: number
  shipping_cents: number
  /** Tax contained in the prices (0 while the US tax rate is 0). */
  tax_cents: number
  store_credit_cents: number
  pm_discount_cents: number
  pm_fee_cents: number
  method: PayMethod
  /** Customer id, else the lower-cased email, else null (never exposed in output). */
  buyer_key: string | null
  /** Imported from the previous app (server-only facts, see isLegacyOrder). */
  legacy: boolean
  tester: boolean
  /** The buyer's first counted order, ever. */
  first_order: boolean
  /** Sum of the order's line-item promotion adjustments (what promotion codes and automatic promotions took off), cents. */
  promotion_discount_cents: number
  /** The payment-method discount credit line (the crypto discount), cents. */
  payment_discount_cents: number
}

export type ReportParams = {
  /** Inclusive LA calendar days, YYYY-MM-DD. */
  from: string
  to: string
  include_legacy: boolean
  exclude_testers: boolean
  /** Defaults to placed. */
  basis?: Basis
}

export type Split = {
  items_cents: number
  shipping_cents: number
  tax_cents: number
  store_credit_cents: number
  pm_discount_cents: number
  pm_fee_cents: number
}

export type DayRow = Split & {
  day: string
  orders: number
  revenue_cents: number
  gross_cents: number
  refunded_cents: number
  /** Orders left out of this day by the tester and import switches (by the day they are booked on). */
  excluded_testers: number
  excluded_imported: number
}

export type Bucket = { orders: number; cents: number }

/** Mutually exclusive cancellation buckets; cents is the original total in each bucket. */
export type CanceledPaid = Bucket & {
  refunded: Bucket
  partly_refunded: Bucket & { refunded_cents: number; not_refunded_cents: number }
  not_refunded: Bucket
  /** Outstanding across both partly refunded and wholly unrefunded cancellations. */
  not_refunded_cents: number
}

export type Summary = {
  range: { from: string; to: string; days: number }
  options: { include_legacy: boolean; exclude_testers: boolean; basis: Basis }
  counted: {
    orders: number
    gross_cents: number
    refunded_cents: number
    revenue_cents: number
    aov_cents: number
    split: Split
    /** Deal costs of counted orders: promotions, the payment-method discount, and both together. */
    promotion_discount_cents: number
    payment_discount_cents: number
    discount_cents: number
  }
  by_origin: { native: Bucket; imported: Bucket }
  unpaid: { orders: number; cents: number; cash_app_orders: number; cash_app_cents: number }
  canceled: { after_payment: CanceledPaid; before_payment: Bucket }
  refunds: { orders: number; cents: number; unknown_orders: number; unknown_cents: number }
  methods: Array<{ method: PayMethod; label: string; orders: number; revenue_cents: number; share: number }>
  customers: { new_orders: number; repeat_orders: number; unknown_orders: number }
  days: DayRow[]
  excluded: { testers: number; imported: number }
}

/** The detail fields of a fact with no capture, refund or money-split data (test fixtures and defaults). */
export const NO_MONEY_DETAIL: Pick<
  OrderFact,
  | "captured_at"
  | "refunded_at"
  | "captures"
  | "refunds"
  | "refund_unknown"
  | "refund_state"
  | "items_cents"
  | "shipping_cents"
  | "tax_cents"
  | "store_credit_cents"
  | "pm_discount_cents"
  | "pm_fee_cents"
  | "promotion_discount_cents"
  | "payment_discount_cents"
> = {
  captured_at: null,
  refunded_at: null,
  captures: [],
  refunds: [],
  refund_unknown: false,
  refund_state: "none",
  items_cents: 0,
  shipping_cents: 0,
  tax_cents: 0,
  store_credit_cents: 0,
  pm_discount_cents: 0,
  pm_fee_cents: 0,
  promotion_discount_cents: 0,
  payment_discount_cents: 0,
}
