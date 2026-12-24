import { decorateCartTotals } from "@medusajs/framework/utils"
import { planPricePreferences, wantedFor, type PricePreferenceRow } from "../price-preferences"

const row = (id: string, attribute: string, value: string, inc = false): PricePreferenceRow => ({ id, attribute, value, is_tax_inclusive: inc })

describe("planning the price preferences", () => {
  const wanted = wantedFor("USD", ["reg_us"])
  it("switches existing USD rows to inclusive and leaves other currencies and regions alone", () => {
    const existing = [row("p1", "currency_code", "eur"), row("p2", "currency_code", "usd"), row("p3", "region_id", "reg_eu"), row("p4", "region_id", "reg_us")]
    expect(planPricePreferences(existing, wanted)).toEqual({ create: [], update: ["p2", "p4"], unchanged: 0 })
  })
  it("creates what is missing", () => {
    expect(planPricePreferences([], wanted)).toEqual({
      create: [{ attribute: "currency_code", value: "usd" }, { attribute: "region_id", value: "reg_us" }],
      update: [],
      unchanged: 0,
    })
  })
  it("is idempotent: a second run over the result changes nothing", () => {
    const first = planPricePreferences([row("p2", "currency_code", "usd"), row("p4", "region_id", "reg_us")], wanted)
    const after = [row("p2", "currency_code", "usd", true), row("p4", "region_id", "reg_us", true)]
    expect(first.update).toHaveLength(2)
    expect(planPricePreferences(after, wanted)).toEqual({ create: [], update: [], unchanged: 2 })
  })
  it("never lists the same preference twice", () => {
    expect(planPricePreferences([], [...wanted, ...wanted]).create).toHaveLength(2)
  })
})

// The same cart priced both ways. Medusa's own totals code decides; this guards what we rely on.
describe("cart totals with tax-inclusive prices", () => {
  const cart = (inclusive: boolean, rate: number) => ({
    id: "cart_1",
    currency_code: "usd",
    items: [
      {
        id: "item_1",
        quantity: 2,
        unit_price: 50,
        is_tax_inclusive: inclusive,
        tax_lines: rate ? [{ id: "tl_1", rate, code: "ca", item_id: "item_1" }] : [],
        adjustments: [],
      },
    ],
    shipping_methods: [{ id: "sm_1", amount: 12.99, is_tax_inclusive: inclusive, tax_lines: [], adjustments: [] }],
    credit_lines: [],
  })
  const totals = (c: object) => {
    const d = decorateCartTotals(c as never) as any
    return { total: Number(d.total), tax: Number(d.tax_total), item_total: Number(d.item_total), shipping: Number(d.shipping_total) }
  }

  it("at the 0% rate the shopper pays exactly what they paid before", () => {
    expect(totals(cart(true, 0))).toEqual(totals(cart(false, 0)))
    expect(totals(cart(true, 0))).toMatchObject({ total: 112.99, tax: 0, item_total: 100, shipping: 12.99 })
  })

  it("with a rate set, the total stays the price and the tax is inside it", () => {
    const inc = totals(cart(true, 10))
    expect(inc.total).toBe(112.99)
    expect(inc.tax).toBeCloseTo(100 - 100 / 1.1, 2)
    // exclusive pricing would ADD the tax: this is what the decision avoids
    expect(totals(cart(false, 10)).total).toBeCloseTo(112.99 + 10, 2)
  })

  // Review finding 4: the cart and order summaries show item_total and shipping_total (tax included). Their sum,
  // less any credit line, must be the total, or the shopper sees rows that do not add up.
  it("the item and shipping rows the storefront shows add up to the total at 10%", () => {
    const d = decorateCartTotals(cart(true, 10) as never) as any
    expect(Number(d.item_total)).toBeCloseTo(100, 2)
    expect(Number(d.shipping_total)).toBeCloseTo(12.99, 2)
    expect(Number(d.item_total) + Number(d.shipping_total)).toBeCloseTo(Number(d.total), 2)
    // The pre-tax subtotal rows miss the included tax: that is the gap the rows used to show.
    expect(Number(d.item_subtotal) + Number(d.shipping_subtotal)).toBeCloseTo(Number(d.total) - Number(d.tax_total), 2)
  })

  it("the same holds with an item discount and with a store-credit line", () => {
    const withDiscount = { ...cart(true, 10), items: [{ ...cart(true, 10).items[0], adjustments: [{ id: "adj_1", item_id: "item_1", amount: 10, code: "SAVE" }] }] }
    const d = decorateCartTotals(withDiscount as never) as any
    expect(Number(d.item_total) + Number(d.shipping_total)).toBeCloseTo(Number(d.total), 2)
    expect(Number(d.discount_total)).toBeGreaterThan(0)
    const withCredit = { ...cart(true, 10), credit_lines: [{ id: "cl_1", amount: 5, reference: "store-credit", reference_id: "h_1" }] }
    const c = decorateCartTotals(withCredit as never) as any
    expect(Number(c.item_total) + Number(c.shipping_total) - 5).toBeCloseTo(Number(c.total), 2)
  })
})
