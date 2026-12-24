import StoreTemplate from "../index"
import BrandPage from "../../../../app/[countryCode]/(main)/brands/[slug]/page"

// Review speed-catalog-pages-fix2 finding 1: a decoration read that fails (the store hero's category count, the brand
// page's "across Flower, Vapes" line) leaves the decoration out AND keeps that render only briefly, like the category
// template, so the fallback is not stored for the routes' full 5 minutes.
const keepBriefly = jest.fn(async () => true)
jest.mock("@lib/util/keep-briefly", () => ({ keepBriefly: (...a: unknown[]) => keepBriefly(...(a as [])) }))

const counts = jest.fn()
const scoped = jest.fn()
jest.mock("@lib/data/catalog", () => ({
  listCategoriesWithCounts: (...a: unknown[]) => counts(...a),
  getCatalogMeta: jest.fn(async () => ({ brandNames: { acme: "Acme" } })),
}))
jest.mock("@lib/data/catalog-query", () => ({
  listingForPage: jest.fn(async () => ({ items: [], total: 3, offset: 0, unavailable: false, stale: false })),
  listingRobots: jest.fn(async () => ({})),
  scopedCatalog: (...a: unknown[]) => scoped(...a),
}))
jest.mock("@modules/store/components/catalog-browser", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/store/components/store-hero", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/layout/components/hero", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/skeletons/templates/skeleton-listing", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/common/components/brand-mark", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/brands/components/brand-banner", () => ({ __esModule: true, default: () => null }))
jest.mock("@lib/brand-logos", () => ({ getBrandLogo: () => null }))
jest.mock("@lib/seo/metadata", () => ({ pageMetadata: () => ({}) }))
jest.mock("next/navigation", () => ({ notFound: () => { throw new Error("404") }, unstable_rethrow: () => {} }))

beforeEach(() => jest.clearAllMocks())

describe("store page hero count", () => {
  it("keeps the render briefly (bounded) when the category count read fails", async () => {
    counts.mockRejectedValue(new Error("The operation was aborted due to timeout"))
    const result = await StoreTemplate({ countryCode: "us" })
    expect(result).toBeTruthy()
    expect(keepBriefly).toHaveBeenCalledWith("store summary", { bounded: true })
  })

  it("does not shorten a healthy render", async () => {
    counts.mockResolvedValue([{ id: "cat" }])
    await StoreTemplate({ countryCode: "us" })
    expect(keepBriefly).not.toHaveBeenCalled()
  })
})

describe("brand page categories line", () => {
  it("keeps the render briefly (bounded) when the categories read fails", async () => {
    scoped.mockRejectedValue(new Error("down"))
    await BrandPage({ params: Promise.resolve({ countryCode: "us", slug: "acme" }) })
    // The catch runs on the read's own promise chain, before anything awaits it.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(keepBriefly).toHaveBeenCalledWith("brand categories", { bounded: true })
  })

  it("does not shorten a healthy render", async () => {
    scoped.mockResolvedValue([{ category: { handle: "flower", name: "Flower" } }])
    await BrandPage({ params: Promise.resolve({ countryCode: "us", slug: "acme" }) })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(keepBriefly).not.toHaveBeenCalled()
  })
})
