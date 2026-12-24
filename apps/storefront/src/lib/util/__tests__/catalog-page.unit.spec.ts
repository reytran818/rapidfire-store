import type { CatalogCategory, CatalogItem } from "../../data/catalog"
import { applyFilters, buildFacet, emptyFilters, FACET_KEYS, parseFilters, sortItems } from "../catalog-filters"
import { MAX_PAGE_SIZE, PAGE_SIZE, parseScope, scopeItems } from "../catalog-page"
import { buildCatalogPage, buildTierView } from "../catalog-page-build"

const make = (i: number, extra: Partial<CatalogItem> = {}) =>
  ({
    id: `p${i}`,
    title: `Item ${String(i).padStart(3, "0")}`,
    brands: [{ slug: i % 2 ? "alpha" : "beta", name: i % 2 ? "Alpha" : "Beta" }],
    brandSlug: i % 2 ? "alpha" : "beta",
    category: { handle: i % 3 ? "flower" : "vapes", name: i % 3 ? "Flower" : "Vapes" },
    tier: i % 4 ? "top" : null,
    tierLabel: i % 4 ? "Top" : null,
    format: null,
    formatLabel: null,
    strain: i % 5 === 0 ? "indica" : "hybrid",
    feelings: i % 7 === 0 ? ["relaxed"] : [],
    thc: null,
    minPrice: 10 + (i % 20),
    maxPrice: 40,
    soldOut: i % 10 === 0,
    onSale: false,
    isNew: false,
    lineage: null,
    productType: null,
    listedAt: "2026-01-01",
    ...extra,
  }) as unknown as CatalogItem

const all = Array.from({ length: 130 }, (_, i) => make(i + 1))

describe("parseScope", () => {
  it("accepts only all, category:x and brand:x", () => {
    expect(parseScope("all")).toBe("all")
    expect(parseScope("category:flower")).toBe("category:flower")
    expect(parseScope("brand:raw-garden")).toBe("brand:raw-garden")
    for (const bad of [null, "", "category:", "brand:Up", "brand:a b", "brand:", "x:y", "all:1"]) expect(parseScope(bad)).toBeNull()
  })
  it.each(["flower/pre-rolls", "Flower", "a_b.c", "a:b:c", "a b", "花", "a".repeat(180), " padded ", "a?b#c&d%"])("preserves the entire supplied handle %s", (handle) => {
    const scope = `category:${handle}` as const
    expect(parseScope(scope)).toBe(scope)
    const item = make(999, { category: { handle, name: "Category" } as CatalogItem["category"] })
    expect(scopeItems([item, make(1)], scope)).toEqual([item])
  })
  it.each(["0", "raw-garden", "a--b", "a".repeat(100)])("accepts the supported brand key %s", (slug) => {
    expect(parseScope(`brand:${slug}`)).toBe(`brand:${slug}`)
  })
  it("scopes by category handle or brand slug", () => {
    expect(scopeItems(all, "all")).toBe(all)
    expect(scopeItems(all, "category:vapes").every((i) => i.category?.handle === "vapes")).toBe(true)
    expect(scopeItems(all, "brand:alpha")).toHaveLength(65)
  })
})

describe("buildCatalogPage", () => {
  it("returns one page of 48 with the total of everything that matches", () => {
    const page = buildCatalogPage(all, emptyFilters())
    expect(page.items).toHaveLength(PAGE_SIZE)
    expect(page.total).toBe(130)
    expect(page.offset).toBe(0)
  })

  it("paging is the same list as the browser used to slice, sold out last", () => {
    const filters = emptyFilters("price_asc")
    const whole = sortItems(applyFilters(all, filters), filters.sort).map((i) => i.id)
    const pages = [0, 48, 96].flatMap((offset) => buildCatalogPage(all, filters, { offset }).items.map((i) => i.id))
    expect(pages).toEqual(whole)
    const last = buildCatalogPage(all, filters, { offset: 96 })
    expect(last.items).toHaveLength(34)
    expect(buildCatalogPage(all, filters, { offset: 500 }).items).toEqual([])
    const soldOutFlags = whole.map((id) => all.find((i) => i.id === id)!.soldOut)
    expect(soldOutFlags).toEqual([...soldOutFlags].sort((a, b) => Number(a) - Number(b)))
  })

  it("filters before paging and counts every facet over the whole scope, not the page", () => {
    const filters = parseFilters(new URLSearchParams("brand=alpha&stock=1"))
    const page = buildCatalogPage(all, filters)
    const expected = applyFilters(all, filters)
    expect(page.total).toBe(expected.length)
    expect(page.items.every((i) => i.brands[0].slug === "alpha" && !i.soldOut)).toBe(true)
    for (const key of FACET_KEYS) expect(page.facets[key]).toEqual(buildFacet(all, filters, key))
    // a facet ignores its own selection so it can still be widened
    expect(page.facets.brand.map((o) => o.value)).toEqual(["alpha", "beta"])
  })

  it("labels the strain and potency options for display, so the browser needs no label tables", () => {
    const lab = all.map((i, n) => (n < 6 ? ({ ...i, thc: 22 } as CatalogItem) : i))
    const { facets } = buildCatalogPage(lab, emptyFilters())
    expect(facets.strain.map((o) => o.label)).toEqual(["Hybrid", "Indica"])
    expect(facets.potency.map((o) => o.label)).toEqual(["High (20-25%)"])
  })

  it("clamps offset and limit and never offers feeling chips with no results", () => {
    expect(buildCatalogPage(all, emptyFilters(), { limit: 100000 }).items).toHaveLength(MAX_PAGE_SIZE)
    expect(buildCatalogPage(all, emptyFilters(), { offset: -5, limit: 0 }).items).toHaveLength(1)
    expect(buildCatalogPage(all, emptyFilters()).facets.feeling.every((f) => f.count > 0)).toBe(true)
  })

  it("an empty result has a total of 0 and no dead end: the facets still list the choices", () => {
    const page = buildCatalogPage(all, parseFilters(new URLSearchParams("q=zzzz")))
    expect(page.total).toBe(0)
    expect(page.items).toEqual([])
    expect(page.facets.category.length).toBeGreaterThan(0)
  })

  it("flags AI feelings only when a shown feeling is AI suggested", () => {
    expect(buildCatalogPage(all, emptyFilters()).aiFeelings).toBe(false)
    const ai = all.map((i) => (i.feelings?.length ? ({ ...i, feelingsSource: "ai_suggested" } as CatalogItem) : i))
    expect(buildCatalogPage(ai, emptyFilters()).aiFeelings).toBe(true)
  })

  it("offers potency only with at least five products of real lab data", () => {
    expect(buildCatalogPage(all, emptyFilters()).potencyAvailable).toBe(false)
    const lab = all.map((i, n) => (n < 5 ? ({ ...i, thc: 20 } as CatalogItem) : i))
    expect(buildCatalogPage(lab, emptyFilters()).potencyAvailable).toBe(true)
  })

  it("orders the tier facet by the category's own tier order", () => {
    const items = [make(1, { tier: "b", tierLabel: "B" }), make(2, { tier: "a", tierLabel: "A" })]
    expect(buildCatalogPage(items, emptyFilters(), { tierOrder: ["b", "a"] }).facets.tier.map((t) => t.value)).toEqual(["b", "a"])
  })
})

describe("buildTierView", () => {
  const category = {
    handle: "flower",
    name: "Flower",
    tiers: [
      { slug: "top", name: "Top" },
      { slug: "empty", name: "Empty" },
    ],
    subcategories: [
      { slug: "jars", name: "Jars" },
      { slug: "none", name: "None" },
    ],
  } as unknown as CatalogCategory
  const scoped = scopeItems(all, "category:flower").map((i, n) => (n % 2 ? ({ ...i, format: "jars" } as CatalogItem) : i))

  it("caps each rail at 20 in-stock products but counts every product of the tier", () => {
    const view = buildTierView(scoped, category)
    const top = view.tiers.find((t) => t.slug === "top")!
    expect(top.count).toBe(scoped.filter((i) => i.tier === "top").length)
    expect(top.items.length).toBeLessThanOrEqual(20)
    expect(top.items.every((i) => !i.soldOut)).toBe(true)
    expect(view.tiers.find((t) => t.slug === "empty")).toMatchObject({ count: 0, items: [] })
  })

  it("collects products outside the category's tiers, brands by count and only subcategories in use", () => {
    const view = buildTierView(scoped, category)
    expect(view.orphans.count).toBe(scoped.filter((i) => !i.tier).length)
    expect(view.brands[0].count).toBeGreaterThanOrEqual(view.brands[1].count)
    expect(view.subcategories.map((s) => s.slug)).toEqual(["jars"])
    expect(view.visibleTiers).toEqual(["top"])
  })
})

describe("search text work", () => {
  it("builds each item's search text once however many facet passes run, with the same page as before", () => {
    let reads = 0
    const item = make(1)
    Object.defineProperty(item, "lineage", { get: () => (reads++, "og kush") })
    const other = make(2)
    const filters = { ...emptyFilters(), q: "kush" }
    const page = buildCatalogPage([item, other], filters, {})
    expect(reads).toBe(1)
    expect(page.total).toBe(1)
    expect(page.items.map((i) => i.id)).toEqual(["p1"])
    expect(page.facets.brand.reduce((n, f) => n + f.count, 0)).toBe(1)
  })
})
