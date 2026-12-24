import CategoryTemplate from "../index"
import type { HttpTypes } from "@medusajs/types"

const pending = new Promise<never>(() => {})
jest.mock("@lib/data/catalog", () => ({
  listCategoriesWithCounts: jest.fn(async () => [{ id: "cat", handle: "flower", name: "Flower", tiers: [] }]),
  getCatalogSummary: jest.fn(async () => ({ categories: [{ handle: "flower", count: 95, available: 90 }] })),
}))
jest.mock("@lib/data/catalog-query", () => ({ queryListingPage: jest.fn(() => pending), listingForPage: jest.fn(() => pending), queryTierViewOrNone: jest.fn(() => pending) }))
jest.mock("@lib/data/deals-public", () => ({ listDeals: jest.fn(() => pending) }))
jest.mock("@modules/categories/components/category-hero", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/store/components/catalog-browser/tiered", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/skeletons/templates/skeleton-listing", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/design/components/action-button", () => ({ __esModule: true, default: () => null }))
jest.mock("next/navigation", () => ({ notFound: () => { throw new Error("404") }, unstable_rethrow: () => {} }))

it("renders the category opening and its real available count while rails and deals are pending", async () => {
  const render = CategoryTemplate({ category: { id: "cat", handle: "flower", name: "Flower" } as HttpTypes.StoreProductCategory, countryCode: "us" })
  const result = await Promise.race([render, new Promise<null>(resolve => setTimeout(() => resolve(null), 100))])
  expect(result).not.toBeNull()
  expect(result!.props.children[0].props.itemCount).toBe(90)
})
