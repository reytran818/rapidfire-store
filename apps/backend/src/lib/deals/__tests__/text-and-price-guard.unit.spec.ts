import { DEAL_SEEDS, validateDealVariations, type DealVariation } from "../config"
import { assessFixedPrice, referenceRegularTotalCents } from "../fixed-price"
import { screenDealText } from "../text"
import type { CatalogProduct } from "../eligibility"

describe("deal text: the testimonial advertising screen runs on titles and descriptions", () => {
  it("the six deals shipped from the previous app pass the screen", () => {
    for (const seed of DEAL_SEEDS) {
      const out = screenDealText({ title: seed.title, description: seed.description ?? null })
      expect({ id: seed.id, blocked: out.blocked, found: out.violations.map((v) => v.match) }).toEqual({ id: seed.id, blocked: false, found: [] })
    }
  })

  it.each([
    ["an effect claim", "Relax with our best flower"],
    ["a health claim", "Great for pain relief"],
    ["potency talk", "Pick 3 extracts, 90% THC"],
    ["a price claim", "Save 50% on every pick"],
    ["a delivery promise", "Delivered in 30 minutes"],
    ["a contact detail", "Questions? owner@example.test"],
    ["a youth appeal word", "Candy flavors kids love"],
  ])("blocks %s in the description", (_label, description) => {
    expect(screenDealText({ title: "Mix and match", description }).blocked).toBe(true)
  })

  it("blocks the same words in the title and tolerates a missing description", () => {
    expect(screenDealText({ title: "Relax bundle", description: null }).blocked).toBe(true)
    expect(screenDealText({ title: "Mix and match 4 oz", description: null }).blocked).toBe(false)
    expect(screenDealText({ title: "Mix and match 4 oz" }).blocked).toBe(false)
  })
})

describe("fixed price guard", () => {
  const regular = 10_000
  it("a deal with no fixed price has nothing to check", () => {
    expect(assessFixedPrice({ fixed_cents: null, regular_total_cents: regular, max_saving_percent: 40 })).toEqual([])
    expect(assessFixedPrice({ fixed_cents: undefined, regular_total_cents: regular, max_saving_percent: 40 })).toEqual([])
  })
  it("refuses a fixed price of zero or less, with or without a regular total", () => {
    for (const regular_total_cents of [regular, null]) {
      const out = assessFixedPrice({ fixed_cents: 0, regular_total_cents, max_saving_percent: 40 })
      expect(out).toEqual([expect.objectContaining({ severity: "block", code: "fixed_price_zero" })])
    }
    expect(assessFixedPrice({ fixed_cents: -5, regular_total_cents: regular, max_saving_percent: 40 })[0]).toMatchObject({ severity: "block" })
  })
  it("refuses a fixed price at or above the regular total (no saving, the shopper pays more or the same)", () => {
    expect(assessFixedPrice({ fixed_cents: regular, regular_total_cents: regular, max_saving_percent: 40 })).toEqual([
      expect.objectContaining({ severity: "block", code: "fixed_price_not_below_regular" }),
    ])
    expect(assessFixedPrice({ fixed_cents: regular + 1, regular_total_cents: regular, max_saving_percent: 40 })[0]).toMatchObject({ severity: "block" })
  })
  it("accepts a fixed price below the regular total, and warns (does not refuse) above the configured maximum saving", () => {
    expect(assessFixedPrice({ fixed_cents: 7_000, regular_total_cents: regular, max_saving_percent: 40 })).toEqual([])
    expect(assessFixedPrice({ fixed_cents: 6_000, regular_total_cents: regular, max_saving_percent: 40 })).toEqual([])
    const warn = assessFixedPrice({ fixed_cents: 5_999, regular_total_cents: regular, max_saving_percent: 40 })
    expect(warn).toEqual([expect.objectContaining({ severity: "warn", code: "saving_above_max" })])
    expect(warn[0].message).toContain("40%")
  })
  it("a maximum saving of 0 switches the warning off", () => {
    expect(assessFixedPrice({ fixed_cents: 100, regular_total_cents: regular, max_saving_percent: 0 })).toEqual([])
  })
  it("without a regular total only the zero check applies", () => {
    expect(assessFixedPrice({ fixed_cents: 100, regular_total_cents: null, max_saving_percent: 40 })).toEqual([])
  })
})

describe("validateDealVariations: a fixed price must be more than zero", () => {
  const base = { total_units: 3, denomination_per_unit: 1, unit_label: "g" }
  it("refuses 0 and keeps null as 'priced by the rule'", () => {
    expect(() => validateDealVariations([{ ...base, fixed_price_cents: 0 }])).toThrow(/more than zero/)
    expect(() => validateDealVariations([{ ...base, fixed_price_cents: -1 }])).toThrow()
    expect(validateDealVariations([{ ...base, fixed_price_cents: null }])[0].fixed_price_cents).toBeNull()
    expect(validateDealVariations([{ ...base }])[0].fixed_price_cents).toBeNull()
    expect(validateDealVariations([{ ...base, fixed_price_cents: 6000 }])[0].fixed_price_cents).toBe(6000)
  })
})

describe("referenceRegularTotalCents: the average regular price of the whole bundle across eligible products", () => {
  const variation: DealVariation = { category_handle: "extracts", total_units: 3, denomination_per_unit: 1, unit_label: "g", fixed_price_cents: null }
  const product = (id: string, priceCents: number): CatalogProduct => ({
    id,
    handle: id,
    title: id,
    category_handles: ["extracts"],
    variants: [{ id: `${id}_v`, title: "1g", denomination: 1, price_cents: priceCents, available: 10 }],
  })
  it("averages unit price x 3 over the eligible products", () => {
    // 3 x 20.00 = 60.00 and 3 x 30.00 = 90.00 -> 75.00
    expect(referenceRegularTotalCents({ category_handles: ["extracts"], excluded: null }, variation, [product("a", 2000), product("b", 3000)])).toBe(7500)
  })
  it("is null when nothing is eligible", () => {
    expect(referenceRegularTotalCents({ category_handles: ["extracts"], excluded: null }, variation, [])).toBeNull()
  })
})
