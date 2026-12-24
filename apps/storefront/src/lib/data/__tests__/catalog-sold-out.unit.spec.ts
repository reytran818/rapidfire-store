jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/config", () => ({ sdk: {} }))
jest.mock("../regions", () => ({ getRegion: jest.fn() }))

import type { HttpTypes } from "@medusajs/types"
import { toCatalogItem } from "../catalog"
import { applyFilters, emptyFilters } from "@lib/util/catalog-filters"
import { isNewProduct } from "@lib/util/new-products"

// Audit 8, finding 1. The same three products are judged by the backend's catalog summary (home New count) and search
// index (a search hit's in_stock) in apps/backend/src/lib/search/__tests__/sold-out-agreement.unit.spec.ts; both tables
// must say the same thing: only a product with a priced size that can be bought is available, New or in stock.
const AGREEMENT = { none: false, unpriced: false, priced: true } as const

const now = Date.parse("2026-11-01T12:00:00Z")
const variant = (id: string, price: number | null, qty: number) =>
  ({
    id,
    title: "3.5 g",
    metadata: {},
    manage_inventory: true,
    allow_backorder: false,
    inventory_quantity: qty,
    calculated_price: price === null ? null : { calculated_amount: price, original_amount: price },
  }) as unknown as HttpTypes.StoreProductVariant

const product = (id: string, variants: HttpTypes.StoreProductVariant[]) =>
  ({ id, handle: id, title: id, created_at: "2026-10-31T12:00:00Z", metadata: {}, variants }) as never

const items = () => {
  const built = [
    product("none", []),
    product("unpriced", [variant("u1", null, 9)]),
    product("priced", [variant("p1", 20, 1)]),
  ].map((p) => toCatalogItem(p, {}, "usd"))
  return built.map((item) => ({
    ...item,
    isNew: isNewProduct({ listedAt: item.listedAt, soldOut: item.soldOut, now, windowDays: 30 }),
  }))
}

it("a product with no sizes, or only unpriced sizes, is sold out and never New", () => {
  const byId = Object.fromEntries(items().map((i) => [i.id, i]))
  expect(byId.none.soldOut).toBe(true)
  expect(byId.unpriced.soldOut).toBe(true)
  expect(byId.priced.soldOut).toBe(false)
  expect(byId.none.isNew).toBe(false)
  expect(byId.unpriced.isNew).toBe(false)
  expect(byId.priced.isNew).toBe(true)
})

it("/store?view=new and the In stock filter agree with the backend table", () => {
  const all = items()
  const newView = applyFilters(all, { ...emptyFilters(), view: "new" }).map((i) => i.id)
  const inStock = applyFilters(all, { ...emptyFilters(), inStock: true }).map((i) => i.id)
  const expected = Object.entries(AGREEMENT).filter(([, ok]) => ok).map(([id]) => id)
  expect(newView).toEqual(expected)
  expect(inStock).toEqual(expected)
})
