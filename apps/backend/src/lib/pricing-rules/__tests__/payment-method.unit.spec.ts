import {
  PAYMENT_DISCOUNT_REFERENCE,
  PAYMENT_FEE_REFERENCE,
  appliedPaymentAdjustments,
  checkPaymentPricing,
  computePaymentAdjustment,
  creditLineFor,
  describeAdjustment,
  paymentMethodKind,
} from "../payment-method"
import { amountToCents } from "../money"
import { DEFAULT_DEALS_FEES_SETTINGS, DealsFeesSettings } from "../settings"

const on: DealsFeesSettings = {
  ...DEFAULT_DEALS_FEES_SETTINGS,
  crypto_discount_enabled: true,
  cashapp_fee_enabled: true,
}

describe("paymentMethodKind", () => {
  it("recognises the two custom rails by provider id prefix", () => {
    expect(paymentMethodKind("pp_crypto_default")).toBe("crypto")
    expect(paymentMethodKind("pp_cashapp_default")).toBe("cashapp")
    expect(paymentMethodKind("pp_octopay_native")).toBeNull()
    expect(paymentMethodKind("pp_system_default")).toBeNull()
    expect(paymentMethodKind(null)).toBeNull()
  })
})

describe("computePaymentAdjustment", () => {
  const totals = { itemTotalCents: 10_000, shippingTotalCents: 1_299 }

  it("is nothing while the rules are OFF (the default)", () => {
    for (const providerId of ["pp_crypto_default", "pp_cashapp_default"]) {
      expect(computePaymentAdjustment({ providerId, ...totals, settings: DEFAULT_DEALS_FEES_SETTINGS })).toBeNull()
    }
  })

  it("crypto discount is a percent of the discounted item total, shipping excluded", () => {
    const adj = computePaymentAdjustment({ providerId: "pp_crypto_default", ...totals, settings: on })
    expect(adj).toMatchObject({ kind: "discount", base_cents: 10_000, amount_cents: 500, percent: 5 })
  })

  it("Cash App fee is a percent of the discounted item total plus shipping", () => {
    const adj = computePaymentAdjustment({ providerId: "pp_cashapp_default", ...totals, settings: on })
    // 11,299 * 5% = 564.95 -> 565
    expect(adj).toMatchObject({ kind: "fee", base_cents: 11_299, amount_cents: 565 })
  })

  it("other providers carry nothing, and each rule switches on its own", () => {
    expect(computePaymentAdjustment({ providerId: "pp_octopay_native", ...totals, settings: on })).toBeNull()
    const onlyCrypto = { ...DEFAULT_DEALS_FEES_SETTINGS, crypto_discount_enabled: true }
    expect(computePaymentAdjustment({ providerId: "pp_cashapp_default", ...totals, settings: onlyCrypto })).toBeNull()
    expect(computePaymentAdjustment({ providerId: "pp_crypto_default", ...totals, settings: onlyCrypto })).not.toBeNull()
  })

  it("uses the configured percent and drops sub-cent results", () => {
    const s = { ...on, crypto_discount_percent: 2.5 }
    expect(computePaymentAdjustment({ providerId: "pp_crypto_default", itemTotalCents: 999, shippingTotalCents: 0, settings: s })?.amount_cents).toBe(25)
    expect(computePaymentAdjustment({ providerId: "pp_crypto_default", itemTotalCents: 5, shippingTotalCents: 0, settings: on })).toBeNull()
    expect(computePaymentAdjustment({ providerId: "pp_crypto_default", itemTotalCents: 10_000, shippingTotalCents: 0, settings: { ...on, crypto_discount_percent: 0 } })).toBeNull()
  })

  it("switching provider changes the adjustment (discount -> fee -> none)", () => {
    const a = computePaymentAdjustment({ providerId: "pp_crypto_default", ...totals, settings: on })
    const b = computePaymentAdjustment({ providerId: "pp_cashapp_default", ...totals, settings: on })
    const c = computePaymentAdjustment({ providerId: "pp_octopay_native", ...totals, settings: on })
    expect([a?.kind, b?.kind, c?.kind]).toEqual(["discount", "fee", undefined])
    const base = 11_299
    expect(base - (a?.amount_cents ?? 0)).toBe(10_799)
    expect(base + (b?.amount_cents ?? 0)).toBe(11_864)
  })
})

describe("credit lines", () => {
  it("a discount is a positive credit, a fee a negative one, both in dollars", () => {
    const discount = creditLineFor({ kind: "discount", provider_id: "pp_crypto_default", percent: 5, base_cents: 10_000, amount_cents: 500, label: "Crypto discount" })
    const fee = creditLineFor({ kind: "fee", provider_id: "pp_cashapp_default", percent: 5, base_cents: 11_299, amount_cents: 565, label: "Cash App fee" })
    expect(discount).toMatchObject({ amount: 5, reference: PAYMENT_DISCOUNT_REFERENCE, reference_id: "pp_crypto_default" })
    expect(fee).toMatchObject({ amount: -5.65, reference: PAYMENT_FEE_REFERENCE, reference_id: "pp_cashapp_default" })
  })

  it("reads them back, ignoring other credit lines (store credit)", () => {
    const applied = appliedPaymentAdjustments(
      [
        { reference: "store_credit", reference_id: "x", amount: 7 },
        { reference: PAYMENT_FEE_REFERENCE, reference_id: "pp_cashapp_default", amount: -5.65, metadata: { percent: 5 } },
      ],
      amountToCents
    )
    expect(applied).toEqual([{ kind: "fee", provider_id: "pp_cashapp_default", amount_cents: 565, percent: 5, label: "Cash App fee" }])
    expect(describeAdjustment(applied[0])).toBe("Cash App fee +$5.65")
    expect(describeAdjustment({ kind: "discount", amount_cents: 450, label: "Crypto discount" })).toBe("Crypto discount -$4.50")
  })
})

describe("checkPaymentPricing (the completion guard)", () => {
  const base = { itemTotalCents: 10_000, shippingTotalCents: 1_299, settings: on }
  const line = (kind: "discount" | "fee", provider_id: string, amount_cents: number) => ({ kind, provider_id, amount_cents, percent: 5, label: "x" })

  it("passes a matching crypto discount and a matching Cash App fee", () => {
    expect(checkPaymentPricing({ ...base, providers: ["pp_crypto_default"], appliedLines: [line("discount", "pp_crypto_default", 500)] }).ok).toBe(true)
    expect(checkPaymentPricing({ ...base, providers: ["pp_cashapp_default"], appliedLines: [line("fee", "pp_cashapp_default", 565)] }).ok).toBe(true)
  })

  it("refuses a missing, wrong-amount or wrong-provider line", () => {
    expect(checkPaymentPricing({ ...base, providers: ["pp_crypto_default"], appliedLines: [] }).ok).toBe(false)
    expect(checkPaymentPricing({ ...base, providers: ["pp_crypto_default"], appliedLines: [line("discount", "pp_crypto_default", 499)] }).ok).toBe(false)
    // paid with crypto but carrying the Cash App fee, or the discount of crypto while paying Cash App
    expect(checkPaymentPricing({ ...base, providers: ["pp_crypto_default"], appliedLines: [line("fee", "pp_cashapp_default", 565)] }).ok).toBe(false)
    expect(checkPaymentPricing({ ...base, providers: ["pp_cashapp_default"], appliedLines: [line("discount", "pp_crypto_default", 500)] }).ok).toBe(false)
  })

  it("refuses leftover lines for a provider that carries none, and duplicated lines", () => {
    expect(checkPaymentPricing({ ...base, providers: ["pp_octopay_native"], appliedLines: [line("discount", "pp_crypto_default", 500)] }).ok).toBe(false)
    expect(checkPaymentPricing({ ...base, providers: ["pp_crypto_default"], appliedLines: [line("discount", "pp_crypto_default", 500), line("discount", "pp_crypto_default", 500)] }).ok).toBe(false)
  })

  it("passes plain carts and a cart whose rules are OFF", () => {
    expect(checkPaymentPricing({ ...base, providers: ["pp_octopay_native"], appliedLines: [] }).ok).toBe(true)
    expect(checkPaymentPricing({ ...base, providers: [], appliedLines: [] }).ok).toBe(true)
    expect(checkPaymentPricing({ ...base, settings: DEFAULT_DEALS_FEES_SETTINGS, providers: ["pp_crypto_default"], appliedLines: [] }).ok).toBe(true)
  })

  it("refuses a stale line after the owner turned the rule off or changed the rate", () => {
    expect(checkPaymentPricing({ ...base, settings: DEFAULT_DEALS_FEES_SETTINGS, providers: ["pp_crypto_default"], appliedLines: [line("discount", "pp_crypto_default", 500)] }).ok).toBe(false)
    expect(checkPaymentPricing({ ...base, settings: { ...on, crypto_discount_percent: 3 }, providers: ["pp_crypto_default"], appliedLines: [line("discount", "pp_crypto_default", 500)] }).ok).toBe(false)
  })

  it("refuses two sessions of different providers that would price differently", () => {
    expect(
      checkPaymentPricing({ ...base, providers: ["pp_crypto_default", "pp_cashapp_default"], appliedLines: [line("discount", "pp_crypto_default", 500)] }).ok
    ).toBe(false)
  })
})
