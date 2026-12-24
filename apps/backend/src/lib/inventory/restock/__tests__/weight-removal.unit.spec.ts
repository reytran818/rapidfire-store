import { parseRestockGrid } from "../sheet"
import { planRestock } from "../match"
import { planRollback } from "../rollback"
import { setRowWarnings } from "../service"
import type { IndexItem } from "../types"

const item: IndexItem = { inventory_item_id: "pool", sku: "flower-pool", title: "Flower", stock_unit: "half_gram", stocked: 1792, reserved: 896, variants: [] }
const plan = (quantity: string, mode = "add", reason = "", note = "", unit = "") => planRestock(parseRestockGrid([
  ["sku", "quantity", "mode", "reason", "note", "unit"],
  [item.sku!, quantity, mode, reason, note, unit],
]).rows, { items: [item] }, "add")

describe("weight receiving and removal", () => {
  it.each(["1 lb", "16 oz", "448 g"])("receives %s", (quantity) => {
    expect(plan(quantity).items[0]).toMatchObject({ before: 1792, after: 2688, delta: 896 })
  })
  it("requires an explicit weight unit instead of guessing from an old file", () => {
    expect(plan("10").rows[0].errors.join(" ")).toMatch(/g, oz or lb/)
  })
  it("supports a unit column, fractions, a plus suffix and weigh-ins", () => {
    expect(plan("1/8", "add", "", "", "oz").items[0].delta).toBe(7)
    expect(plan("+3.5g").items[0].delta).toBe(7)
    expect(plan("448 g", "set").items[0].after).toBe(896)
    expect(plan("0.1g").rows[0].status).toBe("error")
  })
  it("protects reserved stock and reports what can be removed", () => {
    const p = plan("2 lb", "remove", "moved_to_wholesale")
    expect(p.items).toHaveLength(0)
    expect(p.rows[0].errors.join(" ")).toMatch(/448 g.*1 lb/)
    expect(plan("1 lb", "remove", "moved_to_wholesale").items[0]).toMatchObject({ after: 896, delta: -896, removal_reason: "moved_to_wholesale" })
  })
  it("requires a fixed reason and a note for other", () => {
    for (const reason of ["", "not_a_reason", "other"]) expect(plan("1 lb", "remove", reason).rows[0].status).toBe("error")
    expect(plan("1 lb", "remove", "other", "Supplier adjustment").items[0]).toMatchObject({ note: "Supplier adjustment", removal_reason: "other" })
  })
  it("refuses the server-only converted_to_product reason from a file", () => {
    const p = plan("1 lb", "remove", "converted_to_product")
    expect(p.rows[0].status).toBe("error")
    expect(p.rows[0].errors.join(" ")).toMatch(/Make units/)
    // the server-built Make units rows carry the marker and are accepted
    const rows = parseRestockGrid([["sku", "quantity", "mode", "reason"], [item.sku!, "1 lb", "remove", "converted_to_product"]]).rows.map((r) => ({ ...r, server_built: true }))
    expect(planRestock(rows, { items: [item] }, "add").rows[0].status).toBe("ok")
  })
  it("refuses a negative add that could bypass removal attribution", () => {
    expect(plan("-10", "add").rows[0].status).toBe("error")
  })
  it("combines removals and refuses a combined over-removal", () => {
    const rows = parseRestockGrid([["sku", "quantity", "mode", "reason"], [item.sku!, "300g", "remove", "destroyed"], [item.sku!, "300g", "remove", "destroyed"]]).rows
    expect(planRestock(rows, { items: [item] }, "add").items).toHaveLength(0)
  })
  it("undo restores the removed amount without consuming reserved stock", () => {
    const p = plan("1 lb", "remove", "returned_to_supplier").items[0]
    const undo = planRollback([{ ...p, location_id: "warehouse" }], new Map([["pool|warehouse", { stocked: 896, reserved: 896 }]]), new Map())
    expect(undo[0]).toMatchObject({ kind: "restore", adjustment: 896, to: 1792 })
  })
  it("pack pools retain whole-unit quantities and reject weight units", () => {
    const pack = { ...item, stock_unit: null }
    const rows = parseRestockGrid([["sku", "quantity", "mode", "reason"], [item.sku!, "2", "remove", "damaged_or_expired"]]).rows
    expect(planRestock(rows, { items: [pack] }, "add").items[0].delta).toBe(-2)
    const unitRows = parseRestockGrid([["sku", "quantity", "unit"], [item.sku!, "3", "units"]]).rows
    expect(planRestock(unitRows, { items: [pack] }, "add").items[0].delta).toBe(3)
    const weightRows = parseRestockGrid([["sku", "quantity"], [item.sku!, "1 lb"]]).rows
    expect(planRestock(weightRows, { items: [pack] }, "add").rows[0].status).toBe("error")
  })
})


describe("staff weight messages", () => {
  it("formats reservations and stock in weigh-in warnings", () => {
    const rows = parseRestockGrid([["sku", "quantity", "mode"], [item.sku!, "448 g", "set"]]).rows
    const result = planRestock(rows, { items: [{ ...item, reserved: 1000 }] }, "add")
    expect(result.rows[0].warnings).toEqual(["After this, stock (448 g (1 lb)) is below what open orders reserved (500 g (1.1161 lb))."])
  })
  it("formats combined rows in grams", () => {
    const rows = parseRestockGrid([["sku", "quantity"], [item.sku!, "1 g"], [item.sku!, "2 g"]]).rows
    const result = planRestock(rows, { items: [item] }, "add")
    expect(result.rows.every((r) => r.warnings.includes("2 rows change this item together (896 g (2 lb) -> 899 g (2.0067 lb))."))).toBe(true)
  })
  it("formats every count in changed-since-preview messages", () => {
    const warning = setRowWarnings([{ row: 2, before: 1792 }], [{ row: 2, status: "ok", sku: "flower-pool", before: 1000, after: 896, stock_unit: "half_gram", input: { mode: "set" } }])
    expect(warning[0].message).toBe("Stock changed since the preview (896 g (2 lb) then, 500 g (1.1161 lb) now). The exact count 448 g (1 lb) was written over it.")
  })
  it.each([
    [100, 0, 200, "Undoing would leave -50 g in stock."],
    [1000, 900, 200, "Undoing would leave 400 g in stock, below the 450 g (1.0045 lb) that open orders hold."],
  ] as const)("formats undo conflicts with stock %s and reservations %s", (stocked, reserved, delta, reason) => {
    const result = planRollback([{ ...item, location_id: "warehouse", label: "Flower", rows: [2], before: 0, after: delta, delta }], new Map([["pool|warehouse", { stocked, reserved }]]), new Map())
    expect(result[0]).toMatchObject({ kind: "conflict", reason })
  })
  it("formats negative-stock diagnostics and weight limits", () => {
    const rows = parseRestockGrid([["sku", "quantity"], [item.sku!, "1g"]]).rows
    const result = planRestock(rows, { items: [{ ...item, stocked: -10, reserved: 0 }] }, "add")
    expect(result.rows[0].errors).toContain("This would leave -4 g in stock (it has -5 g). Stock cannot go below zero.")
    expect(plan("50001g").rows[0].errors).toContain("Enter a nonnegative weight, up to 50,000 g (111.6071 lb). To take stock out, use remove with a reason.")
  })
  it("preserves count messages for pack pools", () => {
    const warning = setRowWarnings([{ row: 2, before: 10 }], [{ row: 2, status: "ok", sku: "pack-pool", before: 8, after: 12, input: { mode: "set" } }])
    expect(warning[0].message).toBe("Stock changed since the preview (10 then, 8 now). The exact count 12 was written over it.")
  })
})
