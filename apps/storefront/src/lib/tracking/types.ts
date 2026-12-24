export type ConsentMode = "off" | "notice" | "opt-out"

export type TrackingConfig = {
  /** First-party visitor id and event capture. */
  enabled: boolean
  /** FingerprintJS device id. Implies `enabled`. */
  fingerprint: boolean
  consentMode: ConsentMode
  ga4: string | null
  meta: string | null
  tiktok: string | null
  clarity: string | null
}

/** A product as the ad pixels need it. Catalogue data only: no customer data. */
export type TrackItem = {
  productId?: string | null
  variantId?: string | null
  title?: string | null
  /** Unit price in major units (what the cart charges). */
  price?: number | null
  quantity?: number
}

type Money = { items: TrackItem[]; value?: number | null; currency?: string | null }

/**
 * What the app reports (docs/analytics/events.md). Nothing in an event is personal: no email, name,
 * address, phone, payment detail, promo code text or search text. Labels are short machine words.
 */
export type TrackEvent =
  // Commerce events the ad pixels also receive.
  | { type: "page_view"; path: string }
  | { type: "view_item_list"; list: string }
  | { type: "select_item"; list: string; item: TrackItem & { productId: string }; currency?: string | null }
  | { type: "product_view"; item: TrackItem & { productId: string }; currency?: string | null }
  | { type: "search"; results: number }
  | ({ type: "add_to_cart" } & Money)
  | ({ type: "remove_from_cart" } & Money)
  | ({ type: "view_cart" } & Money)
  | ({ type: "begin_checkout" } & Money)
  | ({ type: "add_shipping_info"; option?: string | null } & Money)
  | ({ type: "add_payment_info"; provider: string } & Money)
  | {
      type: "purchase"
      orderId: string
      /** The public order number, used as the pixels' transaction id (never the internal id). */
      displayId?: number | string | null
      items: TrackItem[]
      value: number
      currency: string
    }
  | { type: "view_promotion"; promo: string; count?: number }
  | { type: "select_promotion"; promo: string }
  | { type: "sign_up" }
  | { type: "login" }
  | { type: "lead"; kind: "stock_alert" | "affiliate_apply" | "email_signup" }
  | { type: "contact"; channel: "phone" | "sms" | "email" | "telegram" | "whatsapp" | "signal" }
  // First-party only.
  | { type: "age_gate"; result: "passed" }
  | { type: "address_set"; action: "saved" | "cleared" }
  | { type: "product_sheet_open"; productId: string }
  | { type: "size_pick"; productId?: string | null; variantId?: string | null }
  | { type: "filter_used"; facet: string; on: boolean }
  | { type: "sort_used"; sort: string }
  | { type: "cart_open"; count?: number }
  | { type: "quantity_change"; direction: "up" | "down"; variantId: string; productId?: string | null }
  | { type: "promo_code"; ok: boolean }
  | { type: "checkout_step"; step: "address" | "delivery" | "age" | "shipping" | "payment" | "review" }
  | { type: "payment_method"; provider: string }
  | { type: "order_error"; kind: string }
  | { type: "share"; method?: "native" | "copy" | "fallback" }
  | { type: "tab_bar"; tab: string }
  | { type: "scroll_depth"; pct: 25 | 50 | 75 | 100 }
