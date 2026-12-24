import { centsToAmount, formatCents, percentOfCents } from "./money"
import type { DealsFeesSettings } from "./settings"

// Payment-method pricing (parity O15): a crypto discount and a Cash App processing fee.
// Medusa promotions cannot target a payment provider, so the adjustment is stored as a cart
// CREDIT LINE (it flows into the order at completion, reduces `total`, leaves item_total and the
// shipping tiers alone). A discount is a positive credit, a fee a negative one.

export const PAYMENT_DISCOUNT_REFERENCE = "payment_method_discount"
export const PAYMENT_FEE_REFERENCE = "payment_method_fee"
export const PAYMENT_PRICING_REFERENCES: readonly string[] = [PAYMENT_DISCOUNT_REFERENCE, PAYMENT_FEE_REFERENCE]

export type PaymentMethodKind = "crypto" | "cashapp"

export function paymentMethodKind(providerId: string | null | undefined): PaymentMethodKind | null {
  if (!providerId) {
    return null
  }
  if (providerId.startsWith("pp_crypto_")) {
    return "crypto"
  }
  if (providerId.startsWith("pp_cashapp_")) {
    return "cashapp"
  }
  return null
}

export type PaymentAdjustment = {
  kind: "discount" | "fee"
  provider_id: string
  percent: number
  /** What the percentage was taken from, in cents. */
  base_cents: number
  /** Always positive; the sign lives in the credit line (discount +, fee -). */
  amount_cents: number
  label: string
}

/**
 * The adjustment a payment provider carries for a cart, or null.
 * Crypto discount base: item total (net of promotions), shipping excluded.
 * Cash App fee base: item total (net of promotions) plus shipping, as the old app charged it.
 */
export function computePaymentAdjustment(input: {
  providerId: string | null | undefined
  itemTotalCents: number
  shippingTotalCents: number
  settings: DealsFeesSettings
}): PaymentAdjustment | null {
  const { providerId, settings } = input
  const kind = paymentMethodKind(providerId)
  if (!providerId || !kind) {
    return null
  }
  const items = Math.max(0, Math.round(input.itemTotalCents))
  const shipping = Math.max(0, Math.round(input.shippingTotalCents))
  if (kind === "crypto" && settings.crypto_discount_enabled && settings.crypto_discount_percent > 0) {
    const amount = percentOfCents(items, settings.crypto_discount_percent)
    return amount > 0
      ? {
          kind: "discount",
          provider_id: providerId,
          percent: settings.crypto_discount_percent,
          base_cents: items,
          amount_cents: amount,
          label: "Crypto discount",
        }
      : null
  }
  if (kind === "cashapp" && settings.cashapp_fee_enabled && settings.cashapp_fee_percent > 0) {
    const base = items + shipping
    const amount = percentOfCents(base, settings.cashapp_fee_percent)
    return amount > 0
      ? {
          kind: "fee",
          provider_id: providerId,
          percent: settings.cashapp_fee_percent,
          base_cents: base,
          amount_cents: amount,
          label: "Cash App fee",
        }
      : null
  }
  return null
}

export type CreditLineInput = {
  amount: number
  reference: string
  reference_id: string
  metadata: Record<string, unknown>
}

/** The credit line that carries an adjustment. */
export function creditLineFor(adjustment: PaymentAdjustment): CreditLineInput {
  const signed = adjustment.kind === "discount" ? adjustment.amount_cents : -adjustment.amount_cents
  return {
    amount: centsToAmount(signed),
    reference: adjustment.kind === "discount" ? PAYMENT_DISCOUNT_REFERENCE : PAYMENT_FEE_REFERENCE,
    reference_id: adjustment.provider_id,
    metadata: {
      kind: adjustment.kind,
      provider_id: adjustment.provider_id,
      percent: adjustment.percent,
      base_cents: adjustment.base_cents,
      amount_cents: adjustment.amount_cents,
      label: adjustment.label,
    },
  }
}

type CreditLineLike = {
  id?: string
  amount?: unknown
  reference?: string | null
  reference_id?: string | null
  metadata?: Record<string, unknown> | null
}

export function isPaymentPricingCreditLine(line: CreditLineLike | null | undefined): boolean {
  return !!line?.reference && PAYMENT_PRICING_REFERENCES.includes(line.reference)
}

export type AppliedPaymentAdjustment = {
  kind: "discount" | "fee"
  provider_id: string
  /** Positive. */
  amount_cents: number
  percent: number | null
  label: string
}

/** Reads the payment-method lines off a cart's or order's credit lines (display and checks). */
export function appliedPaymentAdjustments(
  creditLines: CreditLineLike[] | null | undefined,
  toCents: (amount: unknown) => number
): AppliedPaymentAdjustment[] {
  const out: AppliedPaymentAdjustment[] = []
  for (const line of creditLines ?? []) {
    if (!isPaymentPricingCreditLine(line)) {
      continue
    }
    const discount = line.reference === PAYMENT_DISCOUNT_REFERENCE
    const cents = toCents(line.amount)
    const percent = Number(line.metadata?.percent)
    out.push({
      kind: discount ? "discount" : "fee",
      provider_id: line.reference_id ?? "",
      amount_cents: Math.abs(cents),
      percent: Number.isFinite(percent) ? percent : null,
      label: discount ? "Crypto discount" : "Cash App fee",
    })
  }
  return out
}

/** "Crypto discount -$4.50" / "Cash App fee +$2.10" for plain-text surfaces. */
export function describeAdjustment(adjustment: Pick<AppliedPaymentAdjustment, "kind" | "amount_cents" | "label">): string {
  const sign = adjustment.kind === "discount" ? "-" : "+"
  return `${adjustment.label} ${sign}${formatCents(adjustment.amount_cents)}`
}

export type PaymentPricingCheck = { ok: true } | { ok: false; message: string }

export const PAYMENT_PRICING_STALE_MESSAGE =
  "The price for this payment method changed. Please choose your payment method again."

/**
 * Completion check: the payment-method lines on the cart must be exactly what the chosen provider
 * carries now (computed from the cart's own totals and the current settings), and every payable
 * session must be for that provider and for the cart total.
 */
export function checkPaymentPricing(input: {
  providers: string[]
  appliedLines: AppliedPaymentAdjustment[]
  itemTotalCents: number
  shippingTotalCents: number
  settings: DealsFeesSettings
}): PaymentPricingCheck {
  const providers = Array.from(new Set(input.providers.filter(Boolean)))
  if (providers.length > 1) {
    // Medusa authorizes the first session; two providers cannot both match one set of lines.
    const expected = providers.map((p) =>
      computePaymentAdjustment({
        providerId: p,
        itemTotalCents: input.itemTotalCents,
        shippingTotalCents: input.shippingTotalCents,
        settings: input.settings,
      })
    )
    const same = expected.every((e) => (e?.amount_cents ?? 0) === (expected[0]?.amount_cents ?? 0) && e?.kind === expected[0]?.kind)
    if (!same) {
      return { ok: false, message: PAYMENT_PRICING_STALE_MESSAGE }
    }
  }
  const provider = providers[0] ?? null
  const expected = computePaymentAdjustment({
    providerId: provider,
    itemTotalCents: input.itemTotalCents,
    shippingTotalCents: input.shippingTotalCents,
    settings: input.settings,
  })
  const applied = input.appliedLines
  if (!expected) {
    return applied.length ? { ok: false, message: PAYMENT_PRICING_STALE_MESSAGE } : { ok: true }
  }
  if (applied.length !== 1) {
    return { ok: false, message: PAYMENT_PRICING_STALE_MESSAGE }
  }
  const line = applied[0]
  if (line.kind !== expected.kind || line.amount_cents !== expected.amount_cents || line.provider_id !== expected.provider_id) {
    return { ok: false, message: PAYMENT_PRICING_STALE_MESSAGE }
  }
  return { ok: true }
}
