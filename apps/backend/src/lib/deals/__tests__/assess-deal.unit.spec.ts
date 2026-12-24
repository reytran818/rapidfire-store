import { assessDeal } from "../assess-deal"
import type { CatalogProduct } from "../eligibility"

const product = (id: string, priceCents: number): CatalogProduct => ({
  id,
  handle: id,
  title: id,
  category_handles: ["extracts"],
  variants: [{ id: `${id}_v`, title: "1g", denomination: 1, price_cents: priceCents, available: 10 }],
})

const deal = (over: Record<string, unknown> = {}) => ({
  title: "3 x 1g Mix & Match",
  description: "Pick 3 extracts, 1g each",
  status: "active" as const,
  category_handles: ["extracts"],
  excluded: null,
  variations: [{ category_handle: "extracts", total_units: 3, denomination_per_unit: 1, unit_label: "g", fixed_price_cents: null }],
  ...over,
})
const fixed = (cents: number | null) => ({
  variations: [{ category_handle: "extracts", total_units: 3, denomination_per_unit: 1, unit_label: "g", fixed_price_cents: cents }],
})

// two products at 20.00 and 30.00 a gram: the regular 3 g total averages 75.00
const catalog = async () => [product("a", 2000), product("b", 3000)]
const deps = (over: Record<string, unknown> = {}) => ({ maxSavingPercent: 40, loadCatalog: catalog, ...over })

describe("assessDeal (what staff are told when they save a deal)", () => {
  it("accepts a clean deal with no fixed price", async () => {
    expect(await assessDeal(deal(), deps())).toEqual({ errors: [], warnings: [] })
  })

  it("refuses text that breaks the advertising rules, naming the words", async () => {
    const out = await assessDeal(deal({ description: "Relax with 90% THC, save 50% today" }), deps())
    expect(out.errors).toHaveLength(1)
    expect(out.errors[0]).toMatch(/advertising rules/)
    expect(out.errors[0]).toMatch(/Relax/i)
  })

  it("refuses a title that breaks the rules", async () => {
    expect((await assessDeal(deal({ title: "Chill bundle" }), deps())).errors[0]).toMatch(/advertising rules/)
  })

  it("refuses a fixed price of zero", async () => {
    expect((await assessDeal(deal(fixed(0)), deps())).errors[0]).toMatch(/more than \$0/)
  })

  it("refuses a fixed price at or above the average regular total of the bundle", async () => {
    expect((await assessDeal(deal(fixed(7500)), deps())).errors[0]).toMatch(/at or above the regular total \$75\.00/)
    expect((await assessDeal(deal(fixed(9000)), deps())).errors).toHaveLength(1)
  })

  it("warns, but allows, a saving above the configured maximum", async () => {
    // 75.00 -> 40.00 saves 47%
    const out = await assessDeal(deal(fixed(4000)), deps())
    expect(out.errors).toEqual([])
    expect(out.warnings).toHaveLength(1)
    expect(out.warnings[0]).toMatch(/saves 47%/)
    expect((await assessDeal(deal(fixed(4000)), deps({ maxSavingPercent: 0 }))).warnings).toEqual([])
  })

  it("accepts a fixed price with a sensible saving", async () => {
    expect(await assessDeal(deal(fixed(5500)), deps())).toEqual({ errors: [], warnings: [] })
  })

  it("does not load the catalog for a deal without a fixed price", async () => {
    const loadCatalog = jest.fn(catalog)
    await assessDeal(deal(), deps({ loadCatalog }))
    expect(loadCatalog).not.toHaveBeenCalled()
  })

  it("a catalog that cannot be read leaves only the zero check (never a guess)", async () => {
    const out = await assessDeal(deal(fixed(9000)), deps({ loadCatalog: async () => { throw new Error("catalog down") } }))
    expect(out.errors).toEqual([])
    expect(out.warnings[0]).toMatch(/could not be compared/i)
    expect((await assessDeal(deal(fixed(0)), deps({ loadCatalog: async () => { throw new Error("catalog down") } }))).errors[0]).toMatch(/more than \$0/)
  })
})
