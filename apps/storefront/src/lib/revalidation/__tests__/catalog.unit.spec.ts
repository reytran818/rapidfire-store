import { catalogPlan, productQueryTags, parseChange } from "../catalog"

describe("catalog revalidation mapping", () => {
  it("expires the product and its listing dependencies without unrelated details", () => {
    const plan = catalogPlan({ products: [{ id: "prod_a", handle: "alpha" }], categories: [{ id: "cat_a", handle: "flower" }], brands: ["brand-a"] })
    expect(plan.tags).toEqual(expect.arrayContaining(["product:prod_a", "product-handle:alpha", "category:cat_a", "brand:brand-a", "catalog:list", "recommendations", "home", "search-snapshot", "sitemap"]))
    expect(plan.tags).not.toContain("catalog:all")
    expect(plan.tags).not.toContain("categories")
    expect(plan.paths).toEqual(expect.arrayContaining(["/[countryCode]/products/alpha", "/[countryCode]/categories/flower", "/[countryCode]/brands/brand-a", "/sitemap.xml"]))
    expect(plan.tags).not.toContain("product:prod_b")
  })

  it("uses stable tags independent of browser cookies", () => {
    expect(productQueryTags({ handle: "alpha" })).toEqual(["catalog:all", "product-handle:alpha"])
    expect(productQueryTags({ id: ["prod_a", "prod_b"] })).toEqual(["catalog:all", "product:prod_a", "product:prod_b"])
    expect(productQueryTags({ category_id: ["cat_a"] })).toEqual(["catalog:all", "category:cat_a"])
    expect(productQueryTags({})).toEqual(["catalog:all", "catalog:list"])
  })

  it("expires metadata only for category edits and all data for unresolved deletes", () => {
    expect(catalogPlan({ categories: [{ id: "cat_a", handle: "flower" }], categoryMetadata: true }).tags).toContain("categories")
    expect(catalogPlan({ all: true }).tags).toContain("catalog:all")
    expect(catalogPlan({ all: true }).paths).toContain("/[countryCode]/products/[handle]")
  })

  it("refuses arbitrary paths, empty requests and oversized or malformed batches", () => {
    for (const body of [{}, { paths: ["/account"] }, { products: [{ id: "prod_a", handle: "../account" }] }, { products: Array(51).fill({ id: "p" }) }, { all: "yes" }, null]) {
      expect(() => parseChange(body)).toThrow()
    }
    expect(parseChange({ products: [{ id: "prod_a", handle: "alpha" }] }).products).toHaveLength(1)
  })
})

describe("brand slugs in a change", () => {
  it("folds case, trims, and drops shapes with no page instead of rejecting the batch", () => {
    const change = parseChange({ products: [{ id: "prod_a", handle: "alpha" }], brands: ["Raw-Garden", " ok ", "a_b", "x.y"] })
    expect(change.brands).toEqual(["raw-garden", "ok"])
    expect(catalogPlan(change).paths).toContain("/[countryCode]/brands/raw-garden")
  })
})

// Audit 8, finding 4: a product-only change (unpublish, de-list, new photo) refreshes the Deals page, whose lead
// photo tray is read under the catalog:list tag.
describe("the Deals lead photo tray", () => {
  it("is rebuilt by a product-only change", () => {
    const plan = catalogPlan({ products: [{ id: "prod_a", handle: "alpha" }] })
    expect(plan.paths).toContain("/[countryCode]/deals")
    expect(plan.tags).toContain("catalog:list")
  })

  it("reads its products under a tag every catalog change expires", async () => {
    jest.resetModules()
    jest.doMock("server-only", () => ({}), { virtual: true })
    const fetch = jest.fn(async () => ({ products: [{ thumbnail: "https://cdn.example.com/a.webp" }] }))
    jest.doMock("@lib/config", () => ({ sdk: { client: { fetch } } }))
    const { getLeadDealPhotos } = await import("@modules/deals/templates/deal-list-preview")
    const photos = await getLeadDealPhotos({ id: "deal_1", default_variation_index: 0, variations: [{}] } as never)
    expect(photos).toEqual(["https://cdn.example.com/a.webp"])
    const tags = (fetch.mock.calls[0] as unknown as [string, { next: { tags: string[] } }])[1].next.tags
    expect(tags).toEqual(expect.arrayContaining(["deals", "catalog:all", "catalog:list"]))
    for (const product of [{ products: [{ id: "p" }] }, { all: true }]) {
      expect(tags.some((tag) => catalogPlan(product).tags.includes(tag))).toBe(true)
    }
  })
})
