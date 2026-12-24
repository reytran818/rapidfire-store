import type { IndexItem, IndexVariant } from "../../restock/types"
import { evaluateProductStock, variantPurchasable } from "../evaluate"

const variant = (over: Partial<IndexVariant> = {}): IndexVariant => ({
  variant_id: "kit",
  variant_sku: "kit-sku",
  variant_title: "Bundle",
  denomination: "1",
  required_quantity: 1,
  product_id: "p1",
  product_handle: "p1-handle",
  product_title: "Product One",
  product_status: "published",
  product_threshold: null,
  variant_threshold: null,
  manage_inventory: true,
  ...over,
})
const item = (id: string, stocked: number | null, reserved: number | null, variants: IndexVariant[]): IndexItem => ({
  inventory_item_id: id,
  sku: `${id}-sku`,
  title: id,
  stocked,
  reserved,
  variants,
})

describe("one answer per size when a variant draws on several inventory items", () => {
  it("a kit with one empty component is not purchasable, whichever item is read last", () => {
    for (const order of [["a", "b"], ["b", "a"]]) {
      const all: Record<string, IndexItem> = {
        a: item("a", 0, 0, [variant()]),
        b: item("b", 100, 0, [variant()]),
      }
      const rows = evaluateProductStock({ items: order.map((id) => all[id]) }, "p1")
      expect(variantPurchasable(rows).get("kit")).toBe(0)
      // Every row of the route answers the same for that size.
      for (const row of rows) expect(row.sizes.find((s) => s.variant_id === "kit")?.purchasable_units).toBe(0)
    }
  })

  it("takes the smallest whole-unit count over the components, each with its own required quantity", () => {
    const rows = evaluateProductStock(
      {
        items: [
          item("a", 10, 0, [variant({ required_quantity: 2 })]),
          item("b", 9, 0, [variant({ required_quantity: 3 })]),
        ],
      },
      "p1"
    )
    expect(variantPurchasable(rows).get("kit")).toBe(3)
  })

  it("a component with no stock level makes the size unknown, but a sold-out component still wins", () => {
    const unknown = evaluateProductStock(
      { items: [item("a", 5, 0, [variant()]), item("b", null, null, [variant()])] },
      "p1"
    )
    expect(variantPurchasable(unknown).get("kit")).toBeNull()
    const zero = evaluateProductStock(
      { items: [item("a", 0, 0, [variant()]), item("b", null, null, [variant()])] },
      "p1"
    )
    expect(variantPurchasable(zero).get("kit")).toBe(0)
  })

  it("leaves single-item sizes unchanged", () => {
    const rows = evaluateProductStock({ items: [item("a", 10, 4, [variant({ variant_id: "x" }), variant({ variant_id: "y", required_quantity: 3 })])] }, "p1")
    expect([...variantPurchasable(rows)]).toEqual([["x", 6], ["y", 2]])
  })
})
