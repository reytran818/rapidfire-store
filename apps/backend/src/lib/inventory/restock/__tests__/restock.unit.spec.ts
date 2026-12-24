import { parseRestockGrid, parseQuantity } from "../sheet"
import { normaliseSize, planRestock } from "../match"
import { planRollback } from "../rollback"
import type { CatalogIndex, IndexItem } from "../types"

const flower = (handle: string, stocked: number, reserved = 0): IndexItem => ({
  inventory_item_id: `iitem_${handle}`,
  sku: `${handle}-pool`,
  title: `${handle} pool`,
  stocked,
  reserved,
  variants: [
    ["0.125oz", "0.125", 1],
    ["0.25oz", "0.25", 2],
    ["0.5oz", "0.5", 4],
    ["1oz", "1", 8],
  ].map(([title, denom, req]) => ({
    variant_id: `var_${handle}_${denom}`,
    variant_sku: `${handle}-${denom}`,
    variant_title: title as string,
    denomination: denom as string,
    required_quantity: req as number,
    product_id: `prod_${handle}`,
    product_handle: handle,
    product_title: `Product ${handle}`,
  })),
})
const vape = (stocked: number): IndexItem => ({
  inventory_item_id: "iitem_vape",
  sku: "vape-1",
  title: "vape",
  stocked,
  reserved: 0,
  variants: [
    { variant_id: "var_vape", variant_sku: "vape-1", variant_title: "1 unit", denomination: "1", required_quantity: 1, product_id: "prod_vape", product_handle: "vape", product_title: "Vape" },
  ],
})
const index: CatalogIndex = { items: [flower("og", 7, 2), vape(3), { ...vape(0), inventory_item_id: "iitem_nolevel", sku: "nolevel", stocked: null, variants: [] }] }

const grid = (rows: string[][]) => [["sku", "handle", "size", "quantity", "mode"], ...rows]

describe("sheet parsing", () => {
  it("reads headers in any order and common names; numbers rows like the spreadsheet", () => {
    const { rows } = parseRestockGrid([["Qty", "SKU"], ["5", "vape-1"], ["", ""], ["+3", "og-pool"]])
    expect(rows.map((r) => [r.row, r.sku, r.quantity, r.mode])).toEqual([
      [2, "vape-1", 5, null],
      [4, "og-pool", 3, "add"],
    ])
  })
  it("rejects a file without a quantity or key column", () => {
    expect(() => parseRestockGrid([["sku"], ["a"]])).toThrow(/quantity/)
    expect(() => parseRestockGrid([["qty"], ["1"]])).toThrow(/sku|handle/)
  })
  it("flags bad quantities, bad modes and a plus with set", () => {
    const { rows } = parseRestockGrid(grid([["a", "", "", "1.5", ""], ["a", "", "", "x", ""], ["a", "", "", "3", "sideways"], ["a", "", "", "+3", "set"], ["a", "", "", "", ""]]))
    expect(rows.map((r) => r.errors.length > 0)).toEqual([true, true, true, true, true])
  })
  it("parses quantities with thousands separators and trailing .0", () => {
    expect(parseQuantity("1,200").value).toBe(1200)
    expect(parseQuantity("12.0").value).toBe(12)
    expect(parseQuantity(7).value).toBe(7)
    expect(parseQuantity("+5")).toMatchObject({ value: 5, plus: true })
  })
  it("two columns for the same field are an error, never a silent first-wins", () => {
    expect(() => parseRestockGrid([["sku", "On hand", "Quantity"], ["a", "40", "5"]])).toThrow(/ambiguous columns: "On hand" and "Quantity"/)
    expect(() => parseRestockGrid([["sku", "Qty", "Units"], ["a", "1", "2"]])).toThrow(/ambiguous columns/)
    expect(() => parseRestockGrid([["sku", "handle", "size", "weight", "quantity"], ["a", "b", "1/8", "3.5", "1"]])).toThrow(/ambiguous columns/)
  })
  it("count, amount and type are not quantity or mode columns", () => {
    expect(() => parseRestockGrid([["sku", "count"], ["a", "5"]])).toThrow(/quantity/)
    expect(() => parseRestockGrid([["sku", "amount"], ["a", "5"]])).toThrow(/quantity/)
    // A supplier sheet with a Type column (Flower, Pre-roll) next to a real quantity keeps every row valid.
    const { rows } = parseRestockGrid([["sku", "Type", "Quantity"], ["a", "Flower", "5"], ["b", "Pre-roll", "2"]])
    expect(rows.map((r) => [r.mode, r.errors])).toEqual([[null, []], [null, []]])
    // count next to quantity is no longer an ambiguity
    expect(parseRestockGrid([["sku", "Count", "Quantity"], ["a", "99", "5"]]).rows[0].quantity).toBe(5)
  })
  it("mode is read only from an exact mode header", () => {
    expect(parseRestockGrid([["sku", "quantity", "Action"], ["a", "5", "remove"]]).rows[0].mode).toBeNull()
    expect(parseRestockGrid([["sku", "quantity", " Mode "], ["a", "5", "set"]]).rows[0].mode).toBe("set")
  })
  it("limits the row count", () => {
    const big = [["sku", "qty"], ...Array.from({ length: 5001 }, () => ["a", "1"])]
    expect(() => parseRestockGrid(big)).toThrow(/more than/)
  })
})

describe("normaliseSize", () => {
  it.each([["1/8", "0.125"], ["3.5g", "0.125"], ["0.125oz", "0.125"], ["Eighth", "0.125"], ["1 oz", "1"], ["28g", "1"], ["3 units", "3"], ["1 unit", "1"]])(
    "%s",
    (input, expected) => expect(normaliseSize(input)).toBe(expected)
  )
})

describe("planRestock", () => {
  const plan = (rows: ReturnType<typeof parseRestockGrid>["rows"], mode: "set" | "add" = "add") => planRestock(rows, index, mode)
  const parse = (r: string[][]) => parseRestockGrid(grid(r)).rows

  it("adds to a plain item by SKU and shows before and after", () => {
    const p = plan(parse([["vape-1", "", "", "5", ""]]))
    expect(p.rows[0]).toMatchObject({ status: "ok", before: 3, after: 8, delta: 5, via: "item_sku" })
    expect(p.items).toEqual([expect.objectContaining({ inventory_item_id: "iitem_vape", before: 3, after: 8, delta: 5 })])
  })

  it("sets an exact count and reports unchanged rows", () => {
    const p = plan(parse([["vape-1", "", "", "10", "set"]]))
    expect(p.rows[0]).toMatchObject({ after: 10, delta: 7 })
    expect(plan(parse([["vape-1", "", "", "3", "set"]])).rows[0].status).toBe("unchanged")
  })

  it("a size of a shared pool adds quantity x units and says so", () => {
    const p = plan(parse([["", "og", "1/4", "3", "add"]]))
    expect(p.rows[0]).toMatchObject({ status: "ok", factor: 2, delta: 6, after: 13, via: "handle_size" })
    expect(p.rows[0].warnings.join(" ")).toMatch(/shared/)
  })

  it("an exact count by a multi-unit size is refused; by the pool SKU or bare handle it works", () => {
    expect(plan(parse([["", "og", "1oz", "2", "set"]])).rows[0].status).toBe("error")
    expect(plan(parse([["og-pool", "", "", "20", "set"]])).rows[0]).toMatchObject({ status: "ok", after: 20, delta: 13 })
    expect(plan(parse([["", "og", "", "20", "set"]])).rows[0]).toMatchObject({ status: "ok", after: 20, via: "handle" })
  })

  it("combines several add rows for one pool and refuses a set mixed with other rows", () => {
    const p = plan(parse([["", "og", "1/8", "2", "add"], ["", "og", "1oz", "1", "add"]]))
    expect(p.items).toHaveLength(1)
    expect(p.items[0]).toMatchObject({ before: 7, after: 17, delta: 10, rows: [2, 3] })
    const bad = plan(parse([["og-pool", "", "", "20", "set"], ["", "og", "1/8", "1", "add"]]))
    expect(bad.rows.every((r) => r.status === "error")).toBe(true)
    expect(bad.items).toHaveLength(0)
  })

  it("never lets stock go below zero; warns when below reserved", () => {
    expect(plan(parse([["vape-1", "", "", "-5", "add"]])).rows[0].status).toBe("error")
    const w = plan(parse([["og-pool", "", "", "1", "set"]]))
    expect(w.rows[0].status).toBe("ok")
    expect(w.rows[0].warnings.join(" ")).toMatch(/reserved/)
  })

  it("reports unknown SKU, unknown handle, unknown size, missing stock level, bare handle with several sizes", () => {
    const p = plan(parse([["nope", "", "", "1", ""], ["", "nope", "", "1", ""], ["", "og", "2oz", "1", ""], ["nolevel", "", "", "1", ""], ["", "og", "", "1", "add"]]))
    expect(p.rows.map((r) => r.status)).toEqual(["error", "error", "error", "error", "ok"])
  })

  it("matches case-insensitively and by variant SKU", () => {
    const p = plan(parse([["OG-0.5", "", "", "1", "add"]]))
    expect(p.rows[0]).toMatchObject({ via: "variant_sku", factor: 4, delta: 4 })
  })
})

describe("planRollback", () => {
  const change = { inventory_item_id: "i1", location_id: "l1", sku: "s", label: "L", rows: [2], before: 3, after: 8, delta: 5 }
  const key = "i1|l1"
  it("reverses the import's own change and keeps sales made since", () => {
    const [r] = planRollback([change], new Map([[key, { stocked: 6, reserved: 0 }]]), new Map())
    expect(r).toMatchObject({ kind: "restore", from: 6, to: 1, adjustment: -5 })
  })
  it("leaves an item alone when staff or another import changed it afterwards", () => {
    const [r] = planRollback([change], new Map([[key, { stocked: 8, reserved: 0 }]]), new Map([[key, ["staff_edit"]]]))
    expect(r.kind).toBe("conflict")
  })
  it("leaves it alone when the reversal would go negative or below reserved, or the level is gone", () => {
    expect(planRollback([change], new Map([[key, { stocked: 4, reserved: 0 }]]), new Map())[0].kind).toBe("conflict")
    expect(planRollback([change], new Map([[key, { stocked: 8, reserved: 4 }]]), new Map())[0].kind).toBe("conflict")
    expect(planRollback([change], new Map(), new Map())[0].kind).toBe("conflict")
  })
  it("undoing a set that lowered stock raises it back", () => {
    const down = { ...change, before: 10, after: 4, delta: -6 }
    expect(planRollback([down], new Map([[key, { stocked: 4, reserved: 0 }]]), new Map())[0]).toMatchObject({ kind: "restore", to: 10 })
  })
})
