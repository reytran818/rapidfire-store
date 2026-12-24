// Payment-method pricing lines (crypto discount, Cash App fee) as the backend stores them: credit lines on the
// cart and the order (apps/backend/src/lib/pricing-rules/payment-method.ts). A discount is a positive credit, a fee
// a negative one. The total Medusa returns already includes them; these are only for showing the line.

export type CreditLineLike = {
  amount?: number | string | null
  reference?: string | null
  reference_id?: string | null
  metadata?: Record<string, unknown> | null
} | null

export type PaymentPricingLine = {
  kind: "discount" | "fee"
  label: string
  /** Always positive, in major units. */
  amount: number
  percent: number | null
}

export function paymentPricingLines(creditLines: CreditLineLike[] | null | undefined): PaymentPricingLine[] {
  const out: PaymentPricingLine[] = []
  for (const line of creditLines ?? []) {
    if (line?.reference !== "payment_method_discount" && line?.reference !== "payment_method_fee") {
      continue
    }
    const amount = Math.abs(Number(line.amount ?? 0))
    if (!amount) {
      continue
    }
    const percent = Number(line.metadata?.percent)
    const discount = line.reference === "payment_method_discount"
    out.push({
      kind: discount ? "discount" : "fee",
      label: discount ? "Crypto discount" : "Cash App fee",
      amount,
      percent: Number.isFinite(percent) ? percent : null,
    })
  }
  return out
}

/** Payment providers whose price depends on the method (so the checkout must refresh the price when it changes). */
export const priceDependsOnProvider = (providerId: string | null | undefined): boolean =>
  !!providerId && (providerId.startsWith("pp_crypto_") || providerId.startsWith("pp_cashapp_"))
