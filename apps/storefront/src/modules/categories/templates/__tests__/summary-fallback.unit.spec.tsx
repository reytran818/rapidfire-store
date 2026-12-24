import CategoryTemplate from "../index"
import type { HttpTypes } from "@medusajs/types"

// Speed lane: under a loaded backend the summary read behind the hero count could time out and turn the whole first
// visit into the 503 error page. The count now falls back to the same number taken from the listing itself (products
// of the category with a size that can be bought, the summary's own rule); only when neither can be read does the
// page fail.
const pending = new Promise<never>(() => {})
const summary = jest.fn()
const scoped = jest.fn()
jest.mock("@lib/data/catalog", () => ({
  listCategoriesWithCounts: jest.fn(async () => {
    await summary()
    return [{ id: "cat", handle: "flower", name: "Flower", tiers: [] }]
  }),
  getCatalogSummary: (...a: unknown[]) => summary(...a),
  getCatalogMeta: jest.fn(async () => ({ categories: [{ id: "cat", handle: "flower", name: "Flower", tiers: [], highlight: "Wide" }] })),
}))
jest.mock("@lib/data/catalog-query", () => ({
  queryListingPage: jest.fn(() => pending),
  listingForPage: jest.fn(() => pending),
  queryTierViewOrNone: jest.fn(() => pending),
  scopedCatalog: (...a: unknown[]) => scoped(...a),
}))
jest.mock("@lib/data/deals-public", () => ({ listDeals: jest.fn(() => pending) }))
jest.mock("@modules/categories/components/category-hero", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/store/components/catalog-browser/tiered", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/skeletons/templates/skeleton-listing", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/design/components/action-button", () => ({ __esModule: true, default: () => null }))
jest.mock("next/navigation", () => ({ notFound: () => { throw new Error("404") }, unstable_rethrow: () => {} }))

const category = { id: "cat", handle: "flower", name: "Flower" } as HttpTypes.StoreProductCategory
beforeEach(() => jest.clearAllMocks())

it("counts the available products from the listing when the summary read fails", async () => {
  summary.mockRejectedValue(new Error("The operation was aborted due to timeout"))
  scoped.mockResolvedValue([{ soldOut: false }, { soldOut: true }, { soldOut: false }])
  const result = await CategoryTemplate({ category, countryCode: "us" })
  expect(result.props.children[0].props.itemCount).toBe(2)
  expect(result.props.children[0].props.tagline).toBe("Wide")
  expect(scoped).toHaveBeenCalledWith("us", "category:flower")
})

it("uses the summary when it answers, without reading the listing for the count", async () => {
  summary.mockResolvedValue({ categories: [{ handle: "flower", count: 95, available: 90 }] })
  const result = await CategoryTemplate({ category, countryCode: "us" })
  expect(result.props.children[0].props.itemCount).toBe(90)
  expect(scoped).not.toHaveBeenCalled()
})

it("fails only when neither the summary nor the listing can be read", async () => {
  summary.mockRejectedValue(new Error("down"))
  scoped.mockRejectedValue(new Error("down"))
  await expect(CategoryTemplate({ category, countryCode: "us" })).rejects.toThrow("down")
})
