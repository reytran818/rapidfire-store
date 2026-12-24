import { bundleOf } from "../bundle-line"
import { paymentPricingLines, priceDependsOnProvider } from "../payment-pricing"

describe("paymentPricingLines (checkout and confirmation display)", () => {
  it("shows the crypto discount and the Cash App fee as positive amounts with their labels", () => {
    expect(
      paymentPricingLines([
        { reference: "payment_method_discount", amount: 3.5, metadata: { percent: 5 } },
        { reference: "payment_method_fee", amount: -4.25, metadata: { percent: 5 } },
      ])
    ).toEqual([
      { kind: "discount", label: "Crypto discount", amount: 3.5, percent: 5 },
      { kind: "fee", label: "Cash App fee", amount: 4.25, percent: 5 },
    ])
  })
  it("ignores store credit, refunds and empty lines", () => {
    expect(paymentPricingLines([{ reference: "store-credit", amount: 7 }, { reference: "refund", amount: 1 }, null])).toEqual([])
    expect(paymentPricingLines([{ reference: "payment_method_fee", amount: 0 }])).toEqual([])
    expect(paymentPricingLines(null)).toEqual([])
  })
  it("knows which providers carry a price", () => {
    expect(priceDependsOnProvider("pp_crypto_default")).toBe(true)
    expect(priceDependsOnProvider("pp_cashapp_default")).toBe(true)
    expect(priceDependsOnProvider("pp_system_default")).toBe(false)
    expect(priceDependsOnProvider(null)).toBe(false)
  })
})

describe("bundleOf (bag, cart and order labels)", () => {
  it("reads the server-written bundle metadata and nothing else", () => {
    expect(bundleOf({ metadata: { bundle: { instance_id: "bdl_1", deal_title: "Deal" } } })?.deal_title).toBe("Deal")
    expect(bundleOf({ metadata: { bundle: { deal_title: "no instance" } } })).toBeNull()
    expect(bundleOf({ metadata: {} })).toBeNull()
    expect(bundleOf(null)).toBeNull()
  })
})
