jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/config", () => ({ sdk: {} }))
jest.mock("../regions", () => ({ getRegion: jest.fn() }))

import type { HttpTypes } from "@medusajs/types"
import { toCatalogVariants } from "../catalog"

const variant = (id: string, title: string, amount: number, metadata: Record<string, unknown> = {}) =>
  ({
    id,
    title,
    metadata,
    manage_inventory: false,
    allow_backorder: false,
    calculated_price: { calculated_amount: amount, original_amount: amount },
  }) as unknown as HttpTypes.StoreProductVariant

const product = { metadata: {} }

describe("toCatalogVariants: the popular size (original store rule)", () => {
  it("gives the bolt to the first size when staff flagged none", () => {
    const sizes = toCatalogVariants(product, [variant("v1", "3.5 g", 30), variant("v2", "7 g", 55)])
    expect(sizes.map((v) => v.popular)).toEqual([true, false])
  })

  it("keeps the size staff flagged and adds no other", () => {
    const sizes = toCatalogVariants(product, [
      variant("v1", "3.5 g", 30),
      variant("v2", "7 g", 55, { popular: true }),
    ])
    expect(sizes.map((v) => v.popular)).toEqual([false, true])
  })

  it("marks nothing on a product with one size", () => {
    expect(toCatalogVariants(product, [variant("v1", "1 unit", 20)])[0].popular).toBe(false)
  })

  it("marks nothing on a product with one size, even when staff flagged it popular", () => {
    expect(toCatalogVariants(product, [variant("v1", "1 unit", 20, { popular: true })])[0].popular).toBe(false)
  })

  it("counts only priced sizes: one priced size beside an unpriced flagged one carries no bolt", () => {
    const unpriced = { ...variant("v2", "7 g", 0, { popular: true }), calculated_price: null } as unknown as HttpTypes.StoreProductVariant
    const sizes = toCatalogVariants(product, [variant("v1", "3.5 g", 30, { popular: true }), unpriced])
    expect(sizes.map((v) => [v.id, v.popular])).toEqual([["v1", false]])
  })
})
