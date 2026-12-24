import { groupPickList, type PackLine } from "../group"

const line = (over: Partial<PackLine>): PackLine => ({
  order_id: "o1",
  order_number: "1001",
  product_id: "p1",
  variant_id: "v1",
  product_title: "Blue Dream",
  variant_title: "0.125oz",
  sku: "bd-0.125",
  category: "Flower",
  brand: "Brand A",
  quantity: 1,
  ...over,
})

describe("groupPickList", () => {
  it("sums one variant across orders and lists which orders need it", () => {
    const g = groupPickList([line({ quantity: 2 }), line({ order_id: "o2", order_number: "1002", quantity: 3 })])
    const item = g.categories[0].brands[0].items[0]
    expect(item.quantity).toBe(5)
    expect(item.orders).toEqual([{ order_number: "1001", quantity: 2 }, { order_number: "1002", quantity: 3 }])
    expect(g.total_units).toBe(5)
  })
  it("groups by category then brand, alphabetical, with missing values last", () => {
    const g = groupPickList([
      line({ category: "Vapes", brand: "Zed", variant_id: "a" }),
      line({ category: "Flower", brand: null, variant_id: "b" }),
      line({ category: "Flower", brand: "Brand B", variant_id: "c" }),
      line({ category: null, brand: "Brand A", variant_id: "d" }),
      line({ category: "Edibles", brand: "Brand A", variant_id: "e" }),
    ])
    expect(g.categories.map((c) => c.category)).toEqual(["Edibles", "Flower", "Vapes", "Other"])
    expect(g.categories[1].brands.map((b) => b.brand)).toEqual(["Brand B", "No brand"])
  })
  it("keeps sizes of one product as separate items and unit totals consistent", () => {
    const g = groupPickList([line({ variant_id: "a", variant_title: "1/8" }), line({ variant_id: "b", variant_title: "1/4", quantity: 2 })])
    expect(g.categories[0].brands[0].items.map((i) => i.variant)).toEqual(["1/4", "1/8"])
    expect(g.categories[0].units).toBe(3)
    expect(g.orders[0].units).toBe(3)
  })
  it("builds the per-order pack list, numeric order sort, and skips zero quantities", () => {
    const g = groupPickList([line({ order_id: "o10", order_number: "10" }), line({ order_id: "o9", order_number: "9" }), line({ quantity: 0, order_id: "o11", order_number: "11" })])
    expect(g.orders.map((o) => o.order_number)).toEqual(["9", "10"])
  })
})
