import { catalogPlan, isShopSettingsOnly, productQueryTags, parseChange } from "../catalog"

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

describe("shop settings revalidation", () => {
  it("shop settings alone expire one tag and the few pages that show them, never the catalog", () => {
    const plan = catalogPlan(parseChange({ shopSettings: ["contact"] }))
    expect(plan.tags).toEqual(["shop-settings"])
    expect(plan.paths).toEqual(expect.arrayContaining(["/[countryCode]", "/[countryCode]/help"]))
    expect(plan.paths).not.toContain("/[countryCode]/products/[handle]")
    expect(plan.paths).not.toContain("/sitemap.xml")
    // the dashboard and the cart are not edge cached: a tag and no path
    expect(catalogPlan(parseChange({ shopSettings: ["dashboard"] }))).toEqual({ tags: ["shop-settings"], paths: [] })
    expect(isShopSettingsOnly(parseChange({ shopSettings: ["new_window"] }))).toBe(true)
  })

  it("beside a catalog change it only adds its tag", () => {
    const plan = catalogPlan(parseChange({ products: [{ id: "prod_a", handle: "alpha" }], shopSettings: ["order_minimum"] }))
    expect(plan.tags).toEqual(expect.arrayContaining(["shop-settings", "catalog:list", "product:prod_a"]))
    expect(isShopSettingsOnly(parseChange({ all: true, shopSettings: ["contact"] }))).toBe(false)
  })

  it("accepts only the named kinds", () => {
    expect(() => parseChange({ shopSettings: ["contact", "../account"] })).toThrow()
    expect(() => parseChange({ shopSettings: [] })).toThrow("Empty catalog change")
    expect(() => parseChange({ shopSettings: "contact" })).toThrow()
  })
})

it("every kind the backend can send is known here, and Rewards refreshes the Help page only", () => {
  const { readFileSync } = jest.requireActual("node:fs") as typeof import("node:fs")
  const { join } = jest.requireActual("node:path") as typeof import("node:path")
  const source = readFileSync(join(__dirname, "../../../../../backend/src/lib/shop-settings/public-kinds.ts"), "utf8")
  const sent = JSON.parse(/PUBLIC_KINDS = (\[[^\]]*\])/.exec(source)![1]) as string[]
  expect(() => parseChange({ shopSettings: sent })).not.toThrow()
  expect(catalogPlan(parseChange({ shopSettings: ["rewards"] }))).toEqual({ tags: ["shop-settings"], paths: ["/[countryCode]/help"] })
})
