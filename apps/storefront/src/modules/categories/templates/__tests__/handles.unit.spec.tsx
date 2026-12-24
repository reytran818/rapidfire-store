import type { HttpTypes } from "@medusajs/types"

jest.mock("@lib/data/catalog", () => ({ listCategoriesWithCounts: jest.fn(async () => []), getCatalogSummary: jest.fn(async () => ({ categories: [] })) }))
jest.mock("@lib/data/catalog-query", () => {
  const queryListingPage = jest.fn(async () => ({ items: [], total: 0 }))
  return {
    queryListingPage,
    listingForPage: (cc: string, scope: string) => (queryListingPage as jest.Mock)(cc, scope, {}),
    queryTierViewOrNone: jest.fn(async () => null),
  }
})
jest.mock("@lib/data/deals-public", () => ({ listDeals: jest.fn(async () => []) }))
jest.mock("@modules/categories/components/category-hero", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/store/components/catalog-browser/tiered", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/skeletons/templates/skeleton-listing", () => ({ __esModule: true, default: () => null }))
jest.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found") }, unstable_rethrow: () => {} }))

import CategoryTemplate from "../index"
import { queryListingPage } from "@lib/data/catalog-query"

it.each(["flower/pre-rolls", "Flower", "a_b.c", "a:b:c", "a b", "花", "a".repeat(180)])(
  "renders the category page for the supplied Medusa handle %s", async (handle) => {
    jest.clearAllMocks()
    const category = { id: "cat", handle, name: "Category" } as HttpTypes.StoreProductCategory
    const page = await CategoryTemplate({ category, countryCode: "us" })
    expect(page.props["data-testid"]).toBe("category-container")
    expect(queryListingPage).toHaveBeenCalledWith("us", `category:${handle}`, expect.any(Object))
  }
)
