import type { LineItemView, MarketingFooter } from "./layout"

// View models the templates render. They are built from a fixed whitelist of fields
// (see src/lib/email/order-view.ts), so internal data (payment verification, signatures,
// transaction internals, metadata) can never reach an email by accident.

export type AddressView = {
  name: string | null
  /** Street, then "City, ST 12345". */
  lines: string[]
}

export type PaymentInstructions =
  | {
      kind: "crypto"
      /** True once the transaction was verified: the section reads as a receipt. */
      paid: boolean
      symbol: string
      network: string
      /** Exact amount, e.g. "0.004217". */
      amount: string
      address: string
      expiresAt: string | null
      /** Order reference to quote if the customer contacts us. */
      reference: string | null
      notes: string[]
    }
  | {
      kind: "cashapp"
      paid: boolean
      cashtag: string | null
      /** Amount to send, formatted, e.g. "$54.99". */
      amount: string
      /** Reference the customer puts in the Cash App note. */
      reference: string | null
      /** https://cash.app link with the recipient and amount filled in. */
      payUrl: string | null
      /** When an unpaid order is cancelled, formatted. */
      expiresAt: string | null
      notes: string[]
    }

export type PaymentView = {
  /** "Card", "Crypto", "Cash App" ... */
  methodLabel: string | null
  paid: boolean
  instructions: PaymentInstructions | null
}

export type OrderView = {
  id: string
  displayId: string
  firstName: string | null
  placedOn: string | null
  items: LineItemView[]
  /** Subtotal, shipping, discount, tax, total as [label, formatted]. */
  totals: Array<[string, string]>
  total: string
  deliveryWindow?: string | null
  shippingMethod: string | null
  address: AddressView | null
  payment: PaymentView
  /** Customer-facing link to the order, when the customer can open one. */
  viewUrl: string | null
}

export type AccountLinkData = {
  /** "claim" = imported customer who never set a password; "reset" = ordinary reset. */
  kind: "claim" | "reset"
  /** "staff" = admin user resetting an admin password. */
  audience: "customer" | "staff"
  firstName: string | null
  resetUrl: string
  expiresInMinutes: number
}

export type StaffInviteData = {
  email: string
  roleLabel: string
  inviteUrl: string
  /** Written out, with its time zone; null when unknown. */
  expires: string | null
}

export type PaymentReceivedData = {
  order: OrderView
  amount: string
  methodLabel: string | null
}

export type OrderShippedData = {
  order: OrderView
  partial?: boolean
  trackingNumber: string | null
  trackingUrl: string | null
  carrier: string | null
}

export type StaffNewOrderData = {
  displayId: string
  total: string
  itemCount: number
  customerName: string | null
  customerEmail: string | null
  shipTo: string | null
  paymentLabel: string | null
  paid: boolean
  adminUrl: string
}

export type StaffAlertDigestData = {
  /** Alerts already sent in the window. */
  sentInWindow: number
  limit: number
  windowMinutes: number
  adminUrl: string
}

export type StaffActionData = {
  /** Headline, e.g. "PAID CRYPTO ORDER NEEDS STAFF ACTION". */
  title: string
  kind:
    | "paid_crypto_needs_action"
    | "paid_order_canceled_payment"
    | "orphaned_crypto_payment"
    | "expired_crypto_payment"
    | "crypto_capture_failed"
    | "order_pool_oversold"
    | "paid_cart_stock_not_placed"
    | "paid_cart_unavailable_product"
  paymentSessionId: string | null
  cartId: string | null
  orderId: string | null
  reason: string
  detectedAt: string
  adminUrl: string | null
}

// ---- Lifecycle email (lane E) ----------------------------------------------------------------------

export type MarketingConfirmData = {
  firstName: string | null
  confirmUrl: string
  expiresInDays: number
}

/** Guest asked for a back-in-stock notice: the link confirms the address and the request. */
export type StockAlertConfirmData = {
  firstName: string | null
  productTitle: string
  sizeLabel: string | null
  confirmUrl: string
  expiresInDays: number
  marketing: MarketingFooter
}

/** The one back-in-stock email for a request (the customer asked for it). */
export type BackInStockData = {
  firstName: string | null
  productTitle: string
  sizeLabel: string | null
  productUrl: string
  marketing: MarketingFooter
}

/** "Running low?" reminder to a confirmed subscriber who buys this product again. */
export type ReorderReminderData = {
  firstName: string | null
  productTitle: string
  lastOrderedOn: string | null
  productUrl: string
  /** The account's orders page, where each order has the one-tap Reorder button (sign-in required). */
  ordersUrl: string
  marketing: MarketingFooter
}

export type StoreNewsData = {
  /** Staff-written, screened by lib/campaigns/campaign.ts (screenCampaign) before it can be sent. */
  subject: string
  headline: string
  paragraphs: string[]
  /** The shop link, or null for none. It is always the store's own page, never an address staff type. */
  shopUrl: string | null
  marketing: MarketingFooter
  /** Set on a staff test copy; the subject gets "[Test]" and this line explains it. */
  testNote: string | null
}

export type AbandonedCartData = {
  /** 1 = first reminder, 2 = the last one. */
  step: 1 | 2
  firstName: string | null
  items: LineItemView[]
  subtotal: string
  restoreUrl: string
  marketing: MarketingFooter
}

export type WelcomeData = {
  firstName: string | null
  shopUrl: string
  accountUrl: string
  preferencesUrl: string
  /** A promotion code from settings; when set the email is promotional and carries `marketing`. */
  couponCode: string | null
  marketing: MarketingFooter | null
}

export type OrderDeliveredData = {
  /** Holds only what this package contained; no items when that is not known. */
  order: OrderView
  /** Something of the order is still to be delivered. */
  partial?: boolean
  /** `order.items` is one package of several. */
  onePackage?: boolean
  /** Formatted date the fulfilment was marked delivered, when known. */
  deliveredOn: string | null
}

export type OrderRefundedData = {
  order: OrderView
  amount: string
  methodLabel: string | null
  /** True when the refund is paid out by hand (Cash App, crypto): the wording says so. */
  manualPayout: boolean
  /** True when the refund covers the whole order total. */
  full: boolean
}

export type CashAppReminderData = {
  order: OrderView
  /** When the unpaid order is cancelled, formatted. */
  cancelsAt: string
}

export type VerifyEmailData = {
  verifyUrl: string
  /** Minutes until the link expires. */
  expiresInMinutes: number
}
