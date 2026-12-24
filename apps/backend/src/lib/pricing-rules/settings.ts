// "Deals & fees" settings: every rule is configurable in the admin and OFF until the owner
// confirms (docs/owner-decisions.md). Values are the previous app's, for the owner to confirm.

export type PromotionCap = {
  /** Promotion code, upper case (matched case-insensitively). */
  code: string
  /** Largest total discount, in cents, the code may give one cart. */
  max_discount_cents: number
}

export type DealsFeesSettings = {
  /** First-order free Standard Shipping (D8). Old app: threshold $49 in code, $2 in the production setting. */
  first_order_free_shipping_enabled: boolean
  first_order_min_subtotal_cents: number
  /** Crypto discount (O15). Old app: 5% of the discounted item subtotal. */
  crypto_discount_enabled: boolean
  crypto_discount_percent: number
  /** Cash App processing fee (O15). Old app: 5% of the discounted item subtotal plus shipping. */
  cashapp_fee_enabled: boolean
  cashapp_fee_percent: number
  /** Maximum discount for percentage promotions (P9). On by default: it can only reduce a discount. */
  promotion_caps_enabled: boolean
  promotion_caps: PromotionCap[]
  /** Mix-and-match deals: staff are WARNED when a fixed price saves more than this percent against the regular total (0 = never warn). */
  deal_max_saving_percent: number
}

export const DEFAULT_DEALS_FEES_SETTINGS: DealsFeesSettings = {
  first_order_free_shipping_enabled: false,
  first_order_min_subtotal_cents: 4900,
  crypto_discount_enabled: false,
  crypto_discount_percent: 5,
  cashapp_fee_enabled: false,
  cashapp_fee_percent: 5,
  promotion_caps_enabled: true,
  promotion_caps: [{ code: "FIRE20", max_discount_cents: 10000 }],
  deal_max_saving_percent: 40,
}

export const MAX_PERCENT = 50
export const MAX_THRESHOLD_CENTS = 1_000_000

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) {
    return fallback
  }
  return Math.min(max, Math.max(min, n))
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback
}

export function normalisePromotionCaps(raw: unknown): PromotionCap[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<string>()
  const out: PromotionCap[] = []
  for (const entry of raw) {
    const code = typeof entry?.code === "string" ? entry.code.trim().toUpperCase() : ""
    const cents = Math.round(Number(entry?.max_discount_cents))
    if (!code || seen.has(code) || !Number.isFinite(cents) || cents < 0 || cents > MAX_THRESHOLD_CENTS) {
      continue
    }
    seen.add(code)
    out.push({ code, max_discount_cents: cents })
  }
  return out
}

/** Turns stored or posted values into valid settings; anything unreadable falls back to the default (OFF). */
export function normaliseSettings(raw: Partial<Record<keyof DealsFeesSettings, unknown>> | null | undefined): DealsFeesSettings {
  const d = DEFAULT_DEALS_FEES_SETTINGS
  const r = raw ?? {}
  return {
    first_order_free_shipping_enabled: bool(r.first_order_free_shipping_enabled, d.first_order_free_shipping_enabled),
    first_order_min_subtotal_cents: Math.round(
      clampNumber(r.first_order_min_subtotal_cents, d.first_order_min_subtotal_cents, 0, MAX_THRESHOLD_CENTS)
    ),
    crypto_discount_enabled: bool(r.crypto_discount_enabled, d.crypto_discount_enabled),
    crypto_discount_percent: Math.round(clampNumber(r.crypto_discount_percent, d.crypto_discount_percent, 0, MAX_PERCENT) * 100) / 100,
    cashapp_fee_enabled: bool(r.cashapp_fee_enabled, d.cashapp_fee_enabled),
    cashapp_fee_percent: Math.round(clampNumber(r.cashapp_fee_percent, d.cashapp_fee_percent, 0, MAX_PERCENT) * 100) / 100,
    promotion_caps_enabled: bool(r.promotion_caps_enabled, d.promotion_caps_enabled),
    promotion_caps: r.promotion_caps === undefined ? d.promotion_caps : normalisePromotionCaps(r.promotion_caps),
    deal_max_saving_percent: Math.round(clampNumber(r.deal_max_saving_percent, d.deal_max_saving_percent, 0, 100) * 100) / 100,
  }
}
