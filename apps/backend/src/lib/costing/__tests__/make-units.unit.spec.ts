import { parseRestockGrid } from "../../inventory/restock/sheet"
import { planRestock } from "../../inventory/restock/match"
import { allOrNothing, planRollback } from "../../inventory/restock/rollback"
import type { IndexItem } from "../../inventory/restock/types"
import { makeUnitsRows } from "../make-units"
import { makeUnitsCost } from "../unit-cost"
import { applyReceipt } from "../receipt"

const bulk: IndexItem = { inventory_item_id: "bulk", sku: "flower-pool", title: "Flower", stock_unit: "half_gram", stocked: 1792, reserved: 0, variants: [] }
const pool: IndexItem = { inventory_item_id: "pool", sku: "preroll-pool", title: "Pre-roll", stock_unit: null, stocked: 0, reserved: 0, variants: [] }
const avg = { value_micro: 100_000_000_000, units: 896 } // $1000 per lb

describe("Make units", () => {
  const cost = makeUnitsCost({ bulk_average: avg, bulk_half_grams_per_unit: 2, quantity: 100, materials: [{ material_id: "cone", name: "Cone", quantity: 1, unit_micro: 6_000_000 }, { material_id: "tube", name: "Tube", quantity: 1, unit_micro: 14_000_000 }], labour_micro: null })
  if ("error" in cost) throw new Error(cost.error)

  it("takes the grams out of the bulk and adds the units with their exact cost", () => {
    const rows = makeUnitsRows({ bulk_sku: "flower-pool", pool_sku: "preroll-pool", quantity: 100, bulk_grams_per_unit: 1, total_micro: cost.total_micro, supplier: "Farm A" })
    const plan = planRestock(rows, { items: [bulk, pool] }, "add")
    expect(plan.rows.map((r) => r.status)).toEqual(["ok", "ok"])
    const bulkItem = plan.items.find((i) => i.inventory_item_id === "bulk")!
    const poolItem = plan.items.find((i) => i.inventory_item_id === "pool")!
    expect(bulkItem).toMatchObject({ delta: -200, removal_reason: "converted_to_product" })
    expect(poolItem.delta).toBe(100)
    expect(poolItem.cost).toEqual({ total_micro: cost.total_micro, costed_units: 100, uncosted_units: 0, supplier: "Farm A" })
    // the pool's average carries bulk + cone + tube: 22.32 + 0.20 per unit
    const effect = applyReceipt(null, 0, 100, cost.total_micro)
    expect(effect.after).toEqual({ value_micro: cost.total_micro, units: 100 })
    expect(cost.total_micro / 100).toBeCloseTo(223_214_285.71 + 20_000_000, 0)
  })

  it("is refused when the bulk pool lacks the grams", () => {
    const rows = makeUnitsRows({ bulk_sku: "flower-pool", pool_sku: "preroll-pool", quantity: 1000, bulk_grams_per_unit: 1, total_micro: 1, supplier: null })
    const plan = planRestock(rows, { items: [bulk, pool] }, "add")
    expect(plan.rows[0].status).toBe("error")
    expect(plan.rows[0].errors.join(" ")).toMatch(/can be removed now|below zero/)
  })

  it("a made-units cost cannot be forged from a file", () => {
    const rows = parseRestockGrid([["sku", "quantity", "cost_total_micro"], ["preroll-pool", "5", "1"]]).rows
    expect(rows[0].cost_total_micro).toBeUndefined()
    expect(planRestock(rows, { items: [pool] }, "add").items[0].cost?.costed_units).toBe(0)
  })

  it("undo restores both halves or neither", () => {
    const rows = makeUnitsRows({ bulk_sku: "flower-pool", pool_sku: "preroll-pool", quantity: 10, bulk_grams_per_unit: 1, total_micro: 5, supplier: null })
    const plan = planRestock(rows, { items: [bulk, pool] }, "add")
    const changes = plan.items.map((i) => ({ ...i, location_id: "wh", cost: null }))
    // 4 of the 10 pre-rolls were sold (reserved), so the pool cannot be fully reduced
    const current = new Map([["bulk|wh", { stocked: 1772, reserved: 0 }], ["pool|wh", { stocked: 10, reserved: 8 }]])
    const items = planRollback(changes as never, current, new Map())
    expect(items.map((i) => i.kind).sort()).toEqual(["conflict", "restore"])
    const all = allOrNothing(items)
    expect(all.every((i) => i.kind === "conflict")).toBe(true)
  })
})

describe("averageMoved", () => {
  const { averageMoved } = require("../average-guard")
  it("detects a receipt that landed between the read and the lock", () => {
    expect(averageMoved({ value_micro: 5, units: 10 }, { value_micro: 5, units: 10 })).toBe(false)
    expect(averageMoved({ value_micro: 5, units: 10 }, { value_micro: 6, units: 20 })).toBe(true)
    expect(averageMoved(null, { value_micro: 6, units: 20 })).toBe(true)
    expect(averageMoved(null, null)).toBe(false)
  })
  it("makeUnitsRows marks both rows server-built", () => {
    const { makeUnitsRows } = require("../make-units")
    const rows = makeUnitsRows({ bulk_sku: "a-pool", pool_sku: "b-pool", quantity: 2, bulk_grams_per_unit: 3.5, total_micro: 100, supplier: null })
    expect(rows.every((r: any) => r.server_built === true)).toBe(true)
  })
})
