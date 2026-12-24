import { MathBN } from "@medusajs/framework/utils"
import { allocateCents } from "./money"
import type { PromotionCap } from "./settings"

// Maximum discount for percentage promotions (parity P9, FIRE20 "20% off, up to $100").
// Medusa's promotion max_quantity limits how many ITEMS are discounted, not an amount, so the
// cap is applied to the cart's line item adjustments after Medusa computes them.

export type AdjustmentRow = {
  id: string
  item_id?: string | null
  code?: string | null
  amount: unknown
}

export type CapPlan = {
  /** Cent allocations to persist for every adjustment of an over-cap code. */
  changes: Array<{ id: string; item_id: string | null; code: string; cents: number }>
  /** Per code: the discount before and after the cap, for logs and tests. */
  summary: Array<{ code: string; before_cents: number; after_cents: number; cap_cents: number }>
}

/** Keep fractional cents until the code's aggregate has been compared to its cap. */
function exactCents(amount: unknown) {
  let raw = amount
  if (raw && typeof raw === "object") {
    const value = raw as { value?: unknown; bigNumber?: unknown; numeric?: unknown }
    raw = value.value ?? value.bigNumber ?? value.numeric ?? String(raw)
  }
  const value = MathBN.convert(raw as Parameters<typeof MathBN.convert>[0])
  return value.isFinite() && value.isPositive() ? MathBN.mult(value, 100) : MathBN.convert(0)
}

/**
 * Scales a capped code's adjustments down so they add up to the cap, share by share
 * (largest remainder, the parts sum to the cap exactly). Codes at or under their cap are untouched.
 */
export function planPromotionCaps(
  adjustments: AdjustmentRow[],
  caps: PromotionCap[],
  toCents: (amount: unknown) => number
): CapPlan {
  const plan: CapPlan = { changes: [], summary: [] }
  for (const cap of caps) {
    const rows = adjustments.filter((a) => a.code?.toUpperCase() === cap.code.toUpperCase())
    if (!rows.length) {
      continue
    }
    const cents = rows.map((r) => exactCents(r.amount))
    const total = MathBN.sum(...cents)
    if (MathBN.lte(total, cap.max_discount_cents)) {
      continue
    }
    const scaled = allocateCents(cap.max_discount_cents, cents.map((c) => c.toNumber()))
    rows.forEach((row, i) => {
      // Even an allocation equal to the individually rounded amount must be
      // written: the stored adjustment can still contain a fractional excess.
      plan.changes.push({ id: row.id, item_id: row.item_id ?? null, code: row.code as string, cents: scaled[i] })
    })
    plan.summary.push({
      code: cap.code,
      before_cents: toCents(MathBN.div(total, 100)),
      after_cents: scaled.reduce((a, b) => a + b, 0),
      cap_cents: cap.max_discount_cents,
    })
  }
  return plan
}

/** Completion check: no capped code discounts more than its cap. */
export function overCapCodes(
  adjustments: AdjustmentRow[],
  caps: PromotionCap[],
  toCents: (amount: unknown) => number
): string[] {
  return planPromotionCaps(adjustments, caps, toCents).summary.map((s) => s.code)
}
