// Rewards programme settings (one row, key "default"). Pure helpers: no database here.
//
// Defaults come from the old app's production `rewards_config` (docs/parity-audit.md R1): cash back of
// 1.5 / 2 / 3 / 5 % by the order's item subtotal band ($0-98.99 / $99-148.99 / $149-248.99 / $249+) and a $50
// minimum subtotal to redeem. The programme is OFF until the owner confirms them (docs/owner-decisions.md).
// NOT carried over: the +0.5 % bundle bonus, the recency multiplier and the VIP multiplier (owner decisions).

export type EarnTier = { from_cents: number; rate_percent: number }

export type LoyaltySettings = {
  key: string
  /** Master switch. Off: nothing earns and nothing can be redeemed; balances still display. */
  program_enabled: boolean
  /** When the programme was last switched on: only orders PAID after this moment earn (no retroactive credit). */
  program_enabled_since: Date | string | null
  /** Cash-back rate by item subtotal band (after discounts, before store credit). */
  earn_tiers: EarnTier[]
  /** Scales every tier rate. 100 = as listed; the old app paid non-members 50 (owner decision). */
  earn_multiplier_percent: number
  /** Days after the last capture before earned credit becomes spendable (0 = at once). */
  hold_days: number
  /** Smallest item subtotal (after discounts, cents) at which credit can be applied. */
  min_redeem_order_cents: number
  /** Most of the item subtotal (percent) credit may pay for. */
  max_redeem_percent: number
  /** A real payment method always pays at least this much (cents), so no order is fully free. */
  min_cash_due_cents: number
}

export const DEFAULT_EARN_TIERS: EarnTier[] = [
  { from_cents: 0, rate_percent: 1.5 },
  { from_cents: 9_900, rate_percent: 2 },
  { from_cents: 14_900, rate_percent: 3 },
  { from_cents: 24_900, rate_percent: 5 },
]

export const DEFAULT_LOYALTY_SETTINGS: LoyaltySettings = {
  key: "default",
  program_enabled: false,
  program_enabled_since: null,
  earn_tiers: DEFAULT_EARN_TIERS,
  earn_multiplier_percent: 100,
  hold_days: 0,
  min_redeem_order_cents: 5_000,
  max_redeem_percent: 100,
  min_cash_due_cents: 100,
}

/** Validates and sorts tiers. Returns null when the input is not a usable list. */
export function normaliseTiers(raw: unknown): EarnTier[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 12) {
    return null
  }
  const out: EarnTier[] = []
  for (const item of raw) {
    const from = Number((item as EarnTier)?.from_cents)
    const rate = Number((item as EarnTier)?.rate_percent)
    if (!Number.isInteger(from) || from < 0 || !Number.isFinite(rate) || rate < 0 || rate > 100) {
      return null
    }
    out.push({ from_cents: from, rate_percent: Math.round(rate * 1000) / 1000 })
  }
  out.sort((a, b) => a.from_cents - b.from_cents)
  if (out[0].from_cents !== 0) {
    return null
  }
  for (let i = 1; i < out.length; i += 1) {
    if (out[i].from_cents === out[i - 1].from_cents) {
      return null
    }
  }
  return out
}

/** Settings as stored, with defaults for anything missing or unusable. */
export function resolveSettings(row: Partial<Record<keyof LoyaltySettings, unknown>> | null | undefined): LoyaltySettings {
  const d = DEFAULT_LOYALTY_SETTINGS
  const r = row ?? {}
  const int = (v: unknown, fallback: number, min: number, max: number) => {
    const n = Number(v)
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback
  }
  return {
    key: "default",
    program_enabled: r.program_enabled === true,
    program_enabled_since: (r.program_enabled_since as Date | string | null | undefined) ?? null,
    earn_tiers: normaliseTiers(r.earn_tiers) ?? d.earn_tiers,
    earn_multiplier_percent: int(r.earn_multiplier_percent, d.earn_multiplier_percent, 0, 500),
    hold_days: int(r.hold_days, d.hold_days, 0, 365),
    min_redeem_order_cents: int(r.min_redeem_order_cents, d.min_redeem_order_cents, 0, 10_000_000),
    max_redeem_percent: int(r.max_redeem_percent, d.max_redeem_percent, 0, 100),
    min_cash_due_cents: int(r.min_cash_due_cents, d.min_cash_due_cents, 0, 10_000_000),
  }
}
