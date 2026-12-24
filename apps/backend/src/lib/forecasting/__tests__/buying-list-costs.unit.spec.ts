import { buyingListCsv, CSV_COLUMNS, COST_COLUMNS, orderingUnitMicro } from "../csv"

const item = (over: Record<string, unknown>) => ({
  inventory_item_id: "i1", supplier: "Farm A", brand: null, product_title: "Flower", item_title: "Pool", sku: "p", unit_label: "g", suggested_qty: 448, pack_size: null,
  available: 10, incoming: 0, weekly_rate: 5, days_of_cover: 2, lead_time_days: 7, confidence: "high", reason: "r", removed_quantity: 0, needs_reorder: true, ...over,
}) as never

describe("buying list cost columns", () => {
  it("are absent for callers who may not see cost", () => {
    const csv = buyingListCsv([{ item: item({}), quantity: 448 }])
    expect(csv.split("\r\n")[0]).toBe(CSV_COLUMNS.map((c) => `"${c}"`).join(","))
    expect(csv).not.toMatch(/Average cost|cost unknown/)
  })

  it("add average cost per gram, supplier and the estimated order cost", () => {
    // $1000 per lb = 1e11 micro over 896 half-grams
    const unit = Math.round(100_000_000_000 / 896)
    const csv = buyingListCsv([{ item: item({}), quantity: 448 }], new Map([["i1", { unit_micro: unit, last_supplier: "Farm A" }]]))
    const [header, row] = csv.split("\r\n")
    expect(header.endsWith(COST_COLUMNS.map((c) => `"${c}"`).join(","))).toBe(true)
    expect(row).toContain('"2.2321"')
    expect(row.endsWith('"1000.00"')).toBe(true)
  })

  it("an item without cost says cost unknown and estimates nothing", () => {
    const csv = buyingListCsv([{ item: item({}), quantity: 448 }], new Map())
    expect(csv).toContain('"cost unknown"')
  })

  it("pool units whose basis is not a plain count are not priced per ordering unit", () => {
    expect(orderingUnitMicro({ inventory_item_id: "x", unit_label: "units", quantity_compatibility: "shared-count:6" }, 100)).toBeNull()
    expect(orderingUnitMicro({ inventory_item_id: "x", unit_label: "units" }, 100)).toBe(100)
  })

  it("keep the waiting count and the cost cells in their own columns when both are asked for", () => {
    const withProduct = item({ product_id: "prod_a" })
    const csv = buyingListCsv([{ item: withProduct, quantity: 448 }], new Map([["i1", { unit_micro: 1_000_000, last_supplier: "Farm A" }]]), { prod_a: 4 })
    const [header, row] = csv.split("\r\n")
    const cols = header.split('","').map((c) => c.replace(/"/g, ""))
    const cells = row.split('","').map((c) => c.replace(/"/g, ""))
    expect(cols.length).toBe(CSV_COLUMNS.length + COST_COLUMNS.length)
    expect(cells[cols.indexOf(CSV_COLUMNS[CSV_COLUMNS.length - 1])]).toBe("4")
    expect(cells[cols.indexOf(COST_COLUMNS[1])]).toBe("Farm A")
  })
})
