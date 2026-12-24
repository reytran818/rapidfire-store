jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/config", () => ({ sdk: {} }))
jest.mock("../regions", () => ({ getRegion: jest.fn() }))

import { productBadges } from "@modules/design/components/badge"
import { toDetailProduct } from "@lib/util/product-detail"
import { toCatalogItem } from "../catalog"

// Imported legacy flags are not tied to stock or to anything the store verifies:
// they must never show as scarcity wording or as a rating.
const product = (profile: Record<string, unknown>) =>
  ({
    id: "prod_1",
    handle: "sample",
    title: "Sample",
    metadata: {},
    variants: [
      {
        id: "v1",
        title: "3.5 g",
        metadata: {},
        manage_inventory: false,
        allow_backorder: false,
        inventory_quantity: 500,
        calculated_price: { calculated_amount: 30, original_amount: 30 },
      },
    ],
    categories: [],
    strain_profile: profile,
  }) as never

describe("legacy limited and rating flags", () => {
  const profile = { limited: true, rating: 87 }

  it("shows no Limited badge on the tile item", () => {
    const item = toCatalogItem(product(profile), {}, "usd")
    expect(productBadges(item).map((b) => b.label)).not.toContain("Limited")
    expect(item).not.toHaveProperty("limited")
    expect(item).not.toHaveProperty("rating")
  })

  it("shows no Limited badge or rating on the product page", () => {
    const detail = toDetailProduct(product(profile), {}, "usd")
    expect(productBadges(detail).map((b) => b.label)).not.toContain("Limited")
    expect(detail).not.toHaveProperty("limited")
    expect(detail).not.toHaveProperty("rating")
  })

  it("still badges real deals", () => {
    expect(productBadges({ onSale: true, featured: false, tier: null }).map((b) => b.label)).toEqual(["Deal"])
  })
})
