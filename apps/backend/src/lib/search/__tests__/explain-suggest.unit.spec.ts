import { resetCatalogForTesting, setSnapshotForTesting } from "../catalog"
import { buildExplanation } from "../explain"
import { suggest } from "../suggest"
import { emptyFilters, type Filters } from "../types"
import { fixtureSnapshot } from "./fixtures"

const vocab = fixtureSnapshot().vocab
const explain = (patch: Partial<Filters>, extra: Partial<Parameters<typeof buildExplanation>[0]> = {}) =>
  buildExplanation({
    filters: { ...emptyFilters(), ...patch },
    vocab,
    potency_requested: false,
    potency_applied: false,
    unmapped: [],
    similar_title: null,
    cheaper: false,
    relaxed: [],
    ...extra,
  })

describe("explanation", () => {
  it("describes the filters in plain words", () => {
    expect(explain({ strain_types: ["indica"], categories: ["flower"], price_max: 40 })).toBe("Showing indica flower under $40")
    expect(explain({ categories: ["edibles"], subcategories: ["gummy"], price_min: 10, price_max: 20 })).toBe("Showing gummies $10 to $20")
    expect(explain({ brands: ["jeeter"], categories: ["pre-rolls"], sizes: ["3.5g"], in_stock: true })).toBe("Showing in-stock Jeeter pre-rolls in 3.5 g")
    expect(explain({ categories: ["vapes"], sort: "price_asc" })).toBe("Showing vapes, lowest price first")
    expect(explain({ text: "blue dream" })).toBe('Showing products matching "blue dream"')
  })

  it("never implies potency or effects", () => {
    const text = explain({ categories: ["vapes"], sort: "popular" }, { potency_requested: true, potency_applied: false })
    expect(text).toBe("No potency data yet; showing popular vapes")
    expect(text).not.toMatch(/strong|potent|stronger/i)
    expect(explain({ categories: ["vapes"], sort: "potency" }, { potency_requested: true, potency_applied: true })).toBe("Showing vapes, highest THC first")
    expect(explain({ categories: ["edibles"] }, { unmapped: ["sleep"] })).toBe('No effect data yet, so "sleep" is not used as a filter; showing edibles')
  })

  it("says what it relaxed", () => {
    expect(explain({ categories: ["flower"] }, { relaxed: [{ key: "price", label: "under $5" }] })).toBe("No exact match for under $5; showing flower")
  })
})

describe("suggest", () => {
  beforeEach(() => {
    resetCatalogForTesting()
    setSnapshotForTesting(fixtureSnapshot())
  })
  afterEach(() => setSnapshotForTesting(null))
  const dbThatMustNotBeCalled = { raw: jest.fn(async () => ({ rows: [] })) }

  it("completes product names by prefix without touching the database", async () => {
    const r = await suggest({ db: dbThatMustNotBeCalled }, "wedd", ["sc_1"])
    expect(r.products.map((p) => p.title)).toEqual(["Wedding Cake", "Wedding Cake", "Wedding Cake Gummies"])
    expect(dbThatMustNotBeCalled.raw).not.toHaveBeenCalled()
    expect(r.took_ms).toBeLessThan(30)
  })

  it("suggests brands and categories, including through synonyms", async () => {
    const r = await suggest({ db: dbThatMustNotBeCalled }, "jee", ["sc_1"])
    expect(r.brands).toEqual([{ slug: "jeeter", name: "Jeeter" }])
    expect(r.products.map((p) => p.title)).toContain("Jeeter Juice")
    const carts = await suggest({ db: dbThatMustNotBeCalled }, "carts", ["sc_1"])
    expect(carts.categories).toEqual([{ handle: "vapes", name: "Vapes" }])
    const veg = await suggest({ db: dbThatMustNotBeCalled }, "pre", ["sc_1"])
    expect(veg.categories.map((c) => c.handle)).toContain("pre-rolls")
  })

  it("falls back to one trigram query when prefixes find too little", async () => {
    const db = { raw: jest.fn(async () => ({ rows: [{ product_id: "p1", handle: "h", title: "Wedding Cake", thumbnail: null, brand: "X", in_stock: true }] })) }
    const r = await suggest({ db }, "wedng", ["sc_1"])
    expect(db.raw).toHaveBeenCalledTimes(1)
    expect(r.products.map((p) => p.title)).toEqual(["Wedding Cake"])
  })

  it("applies the publishable key's sales channels to the typo fallback", async () => {
    const db = { raw: jest.fn(async () => ({ rows: [] as Array<Record<string, unknown>> })) }
    await suggest({ db }, "wedng", ["sc_web"])
    const [sql, bindings] = db.raw.mock.calls[0] as unknown as [string, unknown[]]
    expect(sql).toContain("d.sales_channel_ids && ?::text[]")
    expect(bindings).toContain('{"sc_web"}')
    // A key with no channel assignment cannot read the fallback at all.
    const open = { raw: jest.fn(async () => ({ rows: [] as Array<Record<string, unknown>> })) }
    await suggest({ db: open }, "wedng")
    expect(open.raw).not.toHaveBeenCalled()
  })

  it("returns nothing for an explicitly empty channel set, including typo fallback", async () => {
    const db = { raw: jest.fn(async () => ({ rows: [] })) }
    expect(await suggest({ db }, "wedd", [])).toMatchObject({ products: [], brands: [], categories: [] })
    expect(db.raw).not.toHaveBeenCalled()
  })

  it("returns nothing for an empty query", async () => {
    expect(await suggest({ db: dbThatMustNotBeCalled }, "  ", ["sc_1"])).toMatchObject({ products: [], brands: [], categories: [] })
  })
})
