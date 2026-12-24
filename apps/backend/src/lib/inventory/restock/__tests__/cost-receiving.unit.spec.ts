import { parseRestockGrid } from "../sheet"
import { planRestock } from "../match"
import { buildStockTemplate } from "../template"
import type { IndexItem } from "../types"

const pool: IndexItem = { inventory_item_id: "pool", sku: "flower-pool", title: "Flower", stock_unit: "half_gram", stocked: 0, reserved: 0, variants: [] }
const pack: IndexItem = { inventory_item_id: "pack", sku: "gummies-10", title: "Gummies", stock_unit: null, stocked: 4, reserved: 0, variants: [] }
const plan = (header: string[], rows: string[][], items: IndexItem[] = [pool, pack]) =>
  planRestock(parseRestockGrid([header, ...rows]).rows, { items }, "add")

describe("restock file cost columns", () => {
  it("reads cost, cost_unit and supplier under common names", () => {
    const { rows } = parseRestockGrid([["SKU", "Qty", "Unit", "Unit cost", "Cost per", "Farm"], ["flower-pool", "1", "lb", "$1,800", "lb", "Green Acres"]])
    expect(rows[0]).toMatchObject({ cost: "$1,800", cost_unit: "lb", supplier: "Green Acres", errors: [] })
  })

  it("1 lb of flower at $1,800 per lb costs $1,800 and stores no per-half-gram float", () => {
    const p = plan(["sku", "quantity", "unit", "cost", "cost_unit", "supplier"], [["flower-pool", "1", "lb", "1800", "lb", "Green Acres"]])
    expect(p.rows[0].cost).toMatchObject({ total_micro: 180_000_000_000, cost_unit: "lb", supplier: "Green Acres" })
    expect(p.items[0].cost).toEqual({ total_micro: 180_000_000_000, costed_units: 896, uncosted_units: 0, supplier: "Green Acres" })
  })

  it("accepts a cost per oz on a lb receipt, converted exactly", () => {
    const p = plan(["sku", "quantity", "unit", "cost", "cost_unit"], [["flower-pool", "2", "lb", "112.5", "oz"]])
    expect(p.items[0].cost?.total_micro).toBe(32 * 112.5 * 100_000_000)
  })

  it("defaults the cost unit to the row's weight unit", () => {
    const p = plan(["sku", "quantity", "unit", "cost"], [["flower-pool", "16", "oz", "100"]])
    expect(p.items[0].cost?.total_micro).toBe(16 * 100 * 100_000_000)
  })

  it("pack pools: cost per unit", () => {
    const p = plan(["sku", "quantity", "cost", "supplier"], [["gummies-10", "40", "4.25", "Acme"]])
    expect(p.items[0].cost).toEqual({ total_micro: 40 * 425_000_000, costed_units: 40, uncosted_units: 0, supplier: "Acme" })
  })

  it("no cost: the units are 'cost unknown', never zero", () => {
    const p = plan(["sku", "quantity"], [["gummies-10", "40"]])
    expect(p.rows[0].cost).toBeUndefined()
    expect(p.items[0].cost).toEqual({ total_micro: 0, costed_units: 0, uncosted_units: 40, supplier: null })
  })

  it("two rows, one costed and one not, keep the split", () => {
    const p = plan(["sku", "quantity", "cost"], [["gummies-10", "10", "5"], ["gummies-10", "6", ""]])
    expect(p.items[0].cost).toEqual({ total_micro: 10 * 500_000_000, costed_units: 10, uncosted_units: 6, supplier: null })
  })

  it("rejects a bad cost at the door", () => {
    expect(plan(["sku", "quantity", "cost"], [["gummies-10", "10", "abc"]]).rows[0].errors[0]).toMatch(/not a dollar amount/)
    expect(plan(["sku", "quantity", "cost"], [["gummies-10", "10", "-4"]]).rows[0].errors[0]).toMatch(/cannot be negative/)
    expect(plan(["sku", "quantity", "unit", "cost", "cost_unit"], [["flower-pool", "1", "lb", "5", "unit"]]).rows[0].errors[0]).toMatch(/not per unit/)
    expect(plan(["sku", "quantity", "cost", "cost_unit"], [["gummies-10", "10", "5", "lb"]]).rows[0].errors[0]).toMatch(/only to flower/)
  })

  it("a removal cannot carry a cost", () => {
    const p = plan(["sku", "quantity", "mode", "reason", "cost"], [["gummies-10", "1", "remove", "destroyed", "5"]])
    expect(p.rows[0].errors.join(" ")).toMatch(/only when receiving/)
    expect(p.items).toHaveLength(0)
  })

  it("an exact count that lowers stock ignores the cost with a warning", () => {
    const p = plan(["sku", "quantity", "mode", "cost"], [["gummies-10", "1", "set", "5"]])
    expect(p.rows[0].warnings.join(" ")).toMatch(/cost was ignored/)
    expect(p.items[0].cost).toBeNull()
  })

  it("the stock template has the cost columns", () => {
    const header = buildStockTemplate({ items: [{ ...pool, stocked: 10 }] }).split("\n")[0]
    expect(header).toContain("cost,cost_unit,supplier")
  })
})
