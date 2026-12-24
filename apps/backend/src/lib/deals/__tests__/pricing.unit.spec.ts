import { DEAL_SEEDS, DealVariation, bundleAmount, validateDealVariations, variationLabel } from "../config"
import { allocateBundleLines, bundleTotalCents, priceBundle, productPriceForBundle } from "../pricing"

const oz8: DealVariation = { total_units: 8, denomination_per_unit: 0.125, unit_label: "oz", denomination_label: "1/8", fixed_price_cents: null }
const g3: DealVariation = { total_units: 3, denomination_per_unit: 1, unit_label: "g", fixed_price_cents: null }

describe("deal config", () => {
  it("the six previous-app deals are seeded with the documented shapes", () => {
    expect(DEAL_SEEDS.map((d) => d.id)).toEqual([
      "build-your-own-oz",
      "mix-match-4oz",
      "extracts-3g",
      "extracts-7g",
      "edibles-prerolls-5",
      "edibles-prerolls-10",
    ])
    const byo = DEAL_SEEDS[0]
    expect(byo.variations.map(variationLabel)).toEqual(["8 x 1/8 oz", "4 x 1/4 oz"])
    expect(byo.variations.map(bundleAmount)).toEqual([1, 1])
    expect(byo.max_per_strain).toBe(2)
    expect(DEAL_SEEDS[1].variations.map(bundleAmount)).toEqual([4])
    expect(DEAL_SEEDS[2].variations.map(bundleAmount)).toEqual([3])
    expect(DEAL_SEEDS[3].variations.map(bundleAmount)).toEqual([7])
    expect(DEAL_SEEDS[4].category_handles).toEqual(["edibles", "pre-rolls"])
    expect(DEAL_SEEDS[5].variations.map(bundleAmount)).toEqual([10])
  })
  it("validates admin edits", () => {
    expect(() => validateDealVariations([{ total_units: 0, denomination_per_unit: 1, unit_label: "g" }])).toThrow()
    expect(() => validateDealVariations([{ total_units: 3, denomination_per_unit: 0, unit_label: "g" }])).toThrow()
    expect(() => validateDealVariations([{ total_units: 3, denomination_per_unit: 1, unit_label: "g", fixed_price_cents: -1 }])).toThrow()
    expect(validateDealVariations([{ total_units: 3, denomination_per_unit: 1, unit_label: "g", fixed_price_cents: 6000 }])[0].fixed_price_cents).toBe(6000)
  })
})

describe("bundle total", () => {
  it("uses the product's real bundle-size price when it has one (8 x 1/8 oz = its 1 oz price)", () => {
    const products = [
      { product_id: "a", unit_price_cents: 2400, bundle_size_price_cents: 14000 },
      { product_id: "b", unit_price_cents: 2000, bundle_size_price_cents: 11000 },
    ]
    expect(productPriceForBundle(products[0], oz8)).toBe(14000)
    // average 12,500 -> already a multiple of 500
    expect(bundleTotalCents(products, oz8)).toBe(12500)
  })

  it("falls back to unit price x amount / unit size (3 x 1g = 3 x the 1g price)", () => {
    const products = [
      { product_id: "a", unit_price_cents: 2000 },
      { product_id: "b", unit_price_cents: 2500 },
      { product_id: "c", unit_price_cents: 3000 },
    ]
    expect(productPriceForBundle(products[0], g3)).toBe(6000)
    expect(bundleTotalCents(products, g3)).toBe(7500)
  })

  it("rounds the average UP to the next $5", () => {
    const products = [
      { product_id: "a", unit_price_cents: 2001 },
      { product_id: "b", unit_price_cents: 2001 },
      { product_id: "c", unit_price_cents: 2001 },
    ]
    // 3 x 20.01 = 60.03 -> 65.00
    expect(bundleTotalCents(products, g3)).toBe(6500)
  })

  it("averages over DISTINCT products, not over units", () => {
    const products = [
      { product_id: "a", unit_price_cents: 1000 },
      { product_id: "a", unit_price_cents: 1000 },
      { product_id: "b", unit_price_cents: 2000 },
    ]
    // distinct a, b: (3000 + 6000) / 2 = 4500
    expect(bundleTotalCents(products, g3)).toBe(4500)
  })

  it("a fixed price wins", () => {
    expect(bundleTotalCents([{ product_id: "a", unit_price_cents: 9999 }], { ...g3, fixed_price_cents: 5500 })).toBe(5500)
  })
})

describe("priceBundle", () => {
  const unit = (variant_id: string, list_cents: number) => ({ variant_id, product_id: variant_id, list_cents })

  it("never charges more than the units cost one by one", () => {
    const products = [
      { product_id: "a", unit_price_cents: 2201 },
      { product_id: "b", unit_price_cents: 2201 },
      { product_id: "c", unit_price_cents: 2201 },
    ]
    const price = priceBundle(products, [unit("a", 2201), unit("b", 2201), unit("c", 2201)], g3)
    expect(price.total_cents).toBe(6603)
    expect(price.savings_cents).toBe(0)
  })

  it("reports the saving against the regular prices", () => {
    const products = [
      { product_id: "a", unit_price_cents: 2400, bundle_size_price_cents: 12000 },
      { product_id: "b", unit_price_cents: 2400, bundle_size_price_cents: 12000 },
    ]
    const units = [
      ...Array.from({ length: 4 }, () => unit("a", 2400)),
      ...Array.from({ length: 4 }, () => unit("b", 2400)),
    ]
    const price = priceBundle(products, units, oz8)
    expect(price).toEqual({ total_cents: 12000, list_cents: 19200, savings_cents: 7200 })
  })

  it("caps a fixed price at the picked units' own total (cheaper picks than the staff average stay buyable)", () => {
    const price = priceBundle([{ product_id: "a", unit_price_cents: 100 }], [unit("a", 100), unit("a", 100), unit("a", 100)], { ...g3, fixed_price_cents: 5000 })
    expect(price.total_cents).toBe(300)
    expect(price.savings_cents).toBe(0)
  })

  it("still honours a fixed price below the units' own total", () => {
    const price = priceBundle([{ product_id: "a", unit_price_cents: 3000 }], [unit("a", 3000), unit("a", 3000), unit("a", 3000)], { ...g3, fixed_price_cents: 7000 })
    expect(price.total_cents).toBe(7000)
  })
})

describe("allocateBundleLines", () => {
  it("the lines add up to the bundle total to the cent", () => {
    const units = [
      { variant_id: "v1", product_id: "p1", list_cents: 2400 },
      { variant_id: "v2", product_id: "p2", list_cents: 2500 },
      { variant_id: "v3", product_id: "p3", list_cents: 2700 },
    ]
    const lines = allocateBundleLines(7000, units)
    expect(lines.reduce((a, l) => a + l.quantity * l.unit_cents, 0)).toBe(7000)
    expect(lines).toHaveLength(3)
  })

  it("merges equal units of one variant into one line", () => {
    const u = { variant_id: "v1", product_id: "p1", list_cents: 2000 }
    const lines = allocateBundleLines(3000, [u, u, u])
    expect(lines).toEqual([{ variant_id: "v1", product_id: "p1", quantity: 3, unit_cents: 1000, list_cents: 2000 }])
  })

  it("splits a variant into two lines when its units end up one cent apart", () => {
    const u = { variant_id: "v1", product_id: "p1", list_cents: 2000 }
    const lines = allocateBundleLines(1001, [u, u]) // 501 + 500
    expect(lines.map((l) => [l.quantity, l.unit_cents])).toEqual([[1, 501], [1, 500]])
    expect(lines.reduce((a, l) => a + l.quantity * l.unit_cents, 0)).toBe(1001)
  })

  it("holds for a real 8-unit oz with uneven prices, over many totals", () => {
    const prices = [2400, 2600, 2600, 3000, 2200, 2200, 2800, 3100]
    const units = prices.map((p, i) => ({ variant_id: `v${i % 5}`, product_id: `p${i % 5}`, list_cents: p }))
    for (let total = 9000; total < 9100; total += 5) {
      const lines = allocateBundleLines(total, units)
      expect(lines.reduce((a, l) => a + l.quantity * l.unit_cents, 0)).toBe(total)
      expect(lines.reduce((a, l) => a + l.quantity, 0)).toBe(8)
    }
  })
})
