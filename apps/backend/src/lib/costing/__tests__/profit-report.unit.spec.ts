import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../__tests__/pglite"
import { loadProfitReport } from "../profit-report"

const facts = [
  { id: "o_ok", day: "2026-10-10", status: "pending", paid: true, total_cents: 1000, refunded_cents: 0, legacy: false, tester: false },
  { id: "o_stale", day: "2026-10-10", status: "pending", paid: true, total_cents: 2000, refunded_cents: 0, legacy: false, tester: false },
]
jest.mock("../../reports/facts", () => ({ cachedOrderFacts: async () => facts }))

// Each query is answered from its SQL text.
const db = {
  raw: async (sql: string): Promise<{ rows: Array<Record<string, unknown>> }> => {
    if (sql.includes("from cost_sale_snapshot")) {
      return { rows: [
        { order_id: "o_ok", line_item_id: "li1", product_id: "p1", quantity: 1, cost_micro: "400000000", parts: null, supplier: null, product_title: "A", line_revenue: 10, returned: 0 },
        // o_stale: the order now has two lines but only one was ever snapshotted
        { order_id: "o_stale", line_item_id: "li2", product_id: "p2", quantity: 1, cost_micro: "900000000", parts: null, supplier: "Supplier B", product_title: "B", line_revenue: 10, returned: 0 },
      ] }
    }
    if (sql.includes("from order_item oi")) {
      return { rows: [
        { order_id: "o_ok", line_item_id: "li1", product_id: "p1", product_title: "A", quantity: 1, line_revenue: 10, returned: 0 },
        { order_id: "o_stale", line_item_id: "li2", product_id: "p2", product_title: "B", quantity: 1, line_revenue: 10, returned: 0 },
        { order_id: "o_stale", line_item_id: "li3", product_id: "p3", product_title: "C", quantity: 1, line_revenue: 10, returned: 0 },
      ] }
    }
    return { rows: [] }
  },
}
jest.mock("../../inventory/settle", () => ({ dbOf: () => db }))

describe("loadProfitReport", () => {
  it("reports an order whose snapshots do not cover its current lines as uncosted, never as costed or free", async () => {
    const report = await loadProfitReport({ resolve: () => ({}) as never }, { from: "2026-10-01", to: "2026-10-31", include_legacy: true, exclude_testers: false } as never)
    expect(report.profit.costed.orders).toBe(1)
    expect(report.profit.uncosted.orders).toBe(1)
    expect(report.profit.uncosted.sales_cents).toBe(2000)
    expect(report.profit.complete).toBe(false)
    // the stale order's snapshot cost is not in the product table's cost
    const stale = report.by_product.find((g) => g.title === "B")
    expect(stale?.cogs_cents).toBe(0)
    expect(stale?.unknown_units).toBe(1)
    expect(stale?.revenue_cents).toBe(1000)
    expect(report.by_product.find((g) => g.key === "p3")).toMatchObject({
      units: 1, revenue_cents: 1000, unknown_revenue_cents: 1000, unknown_units: 1, known_revenue_cents: 0, cogs_cents: 0, profit_cents: 0,
    })
    expect(report.by_supplier.find((g) => g.key === "Supplier B")).toMatchObject({
      revenue_cents: 1000, unknown_revenue_cents: 1000, unknown_units: 1, known_revenue_cents: 0,
    })
    expect(report.by_supplier.find((g) => g.key === "unknown")).toMatchObject({
      revenue_cents: 2000, unknown_revenue_cents: 1000, unknown_units: 1, known_revenue_cents: 1000,
    })
    for (const groups of [report.by_product, report.by_supplier]) {
      expect(groups.reduce((sum, g) => sum + g.revenue_cents, 0)).toBe(3000)
      expect(groups.reduce((sum, g) => sum + g.unknown_revenue_cents, 0)).toBe(2000)
    }
  })
})


it.each([[10000, 10000], [8000, 2500], [8000, 0]])("allocates net revenue after refunds and promotions to both profit tables: total %i refund %i", async (total, refunded) => {
  const original = { ...facts[0] }
  Object.assign(facts[0], { total_cents: total, refunded_cents: refunded })
  const raw = jest.spyOn(db, "raw").mockImplementation(async (sql: string) => {
    if (sql.includes("from cost_sale_snapshot")) return { rows: [
      { order_id: "o_ok", line_item_id: "li1", product_id: "p1", quantity: 1, cost_micro: "6000000000", parts: null, supplier: "Supplier", product_title: "A", line_revenue: 100, returned: 0 },
    ] }
    if (sql.includes("from order_item oi")) return { rows: [
      { order_id: "o_ok", line_item_id: "li1", product_id: "p1", product_title: "A", quantity: 1, line_revenue: 100, returned: 0 },
    ] }
    return { rows: [] }
  })
  try {
    const report = await loadProfitReport({ resolve: () => ({}) as never }, { from: "2026-10-01", to: "2026-10-31", include_legacy: true, exclude_testers: false } as never)
    const net = Math.max(0, total - refunded)
    for (const group of [report.by_product[0], report.by_supplier[0]]) {
      expect(group.known_revenue_cents).toBe(net)
      expect(group.profit_cents).toBe(net - 6000)
    }
    expect(report.profit.costed.sales_cents).toBe(net)
  } finally {
    Object.assign(facts[0], original)
    raw.mockRestore()
  }
})

it.each([[100, 50], [0, 0]])("reconciles allocated cents across multiple products and suppliers (weights %i, %i)", async (first, second) => {
  const original = { ...facts[0] }
  Object.assign(facts[0], { total_cents: 9999, refunded_cents: 2000 })
  const lines = [
    { order_id: "o_ok", line_item_id: "li1", product_id: "p1", quantity: 1, cost_micro: "6000000000", parts: null, supplier: "Supplier A", product_title: "A", line_revenue: first, returned: 0 },
    { order_id: "o_ok", line_item_id: "li2", product_id: "p2", quantity: 1, cost_micro: "3000000000", parts: null, supplier: "Supplier B", product_title: "B", line_revenue: second, returned: 0 },
  ]
  const raw = jest.spyOn(db, "raw").mockImplementation(async (sql: string) => {
    if (sql.includes("from cost_sale_snapshot")) return { rows: [...lines].reverse() }
    if (sql.includes("from order_item oi")) return { rows: lines }
    return { rows: [] }
  })
  try {
    const report = await loadProfitReport({ resolve: () => ({}) as never }, { from: "2026-10-01", to: "2026-10-31", include_legacy: true, exclude_testers: false } as never)
    for (const groups of [report.by_product, report.by_supplier]) {
      expect(groups.reduce((sum, g) => sum + g.known_revenue_cents, 0)).toBe(report.profit.costed.sales_cents)
      expect(groups.reduce((sum, g) => sum + g.profit_cents, 0)).toBe(-1001)
      expect(groups.map((g) => g.revenue_cents).sort()).toEqual(first ? [2666, 5333] : [3999, 4000])
    }
  } finally {
    Object.assign(facts[0], original)
    raw.mockRestore()
  }
})

it.each([false, true])("allocates using current quantities and excludes removed snapshot lines (snapshots present: %s)", async (hasSnapshots) => {
  const current = [
    { order_id: "o_stale", line_item_id: "li2", product_id: "p2", product_title: "B", quantity: 3, line_revenue: 30, returned: 0 },
    { order_id: "o_stale", line_item_id: "li3", product_id: "p3", product_title: "C", quantity: 1, line_revenue: 10, returned: 0 },
  ]
  const raw = jest.spyOn(db, "raw").mockImplementation(async (sql: string) => {
    if (sql.includes("from order_item oi")) return { rows: current }
    if (sql.includes("from cost_sale_snapshot") && hasSnapshots) return { rows: [
      { ...current[0], quantity: 1, line_revenue: 10, cost_micro: "900000000", parts: null, supplier: "Supplier B" },
      { order_id: "o_stale", line_item_id: "removed", product_id: "removed", product_title: "Removed", quantity: 1, line_revenue: 100, cost_micro: "100000000", parts: null, supplier: "Removed supplier", returned: 0 },
    ] }
    return { rows: [] }
  })
  try {
    const report = await loadProfitReport({ resolve: () => ({}) as never }, { from: "2026-10-01", to: "2026-10-31", include_legacy: true, exclude_testers: false } as never)
    expect(report.by_product).toEqual([
      expect.objectContaining({ key: "p2", units: 3, revenue_cents: 1500, unknown_revenue_cents: 1500, unknown_units: 3, cogs_cents: 0, profit_cents: 0 }),
      expect.objectContaining({ key: "p3", units: 1, revenue_cents: 500, unknown_revenue_cents: 500, unknown_units: 1, cogs_cents: 0, profit_cents: 0 }),
    ])
    expect(report.by_supplier.reduce((sum, g) => sum + g.unknown_revenue_cents, 0)).toBe(2000)
    expect(report.by_supplier.some((g) => g.key === "Removed supplier")).toBe(false)
  } finally {
    raw.mockRestore()
  }
})

describe("profit report SQL", () => {
  let sqlDb: PGlite

  // Cold WebAssembly initialization has its own budget on a loaded test host; the setup after it keeps its own.
  beforeAll(async () => {
    sqlDb = await newPGlite()
  }, PGLITE_TIMEOUT_MS)
  beforeAll(async () => {
    await sqlDb.exec(`
      create table "order" (id text, version int);
      create table order_item (order_id text, item_id text, version int, quantity numeric, unit_price numeric, return_received_quantity numeric, deleted_at timestamptz);
      create table order_line_item (id text, product_id text, product_title text, variant_title text, unit_price numeric);
      create table cost_sale_snapshot (order_id text, line_item_id text, product_id text, quantity numeric, cost_micro bigint, parts jsonb, supplier text, deleted_at timestamptz);
      insert into "order" values ('o_ok', 1), ('o_stale', 2);
      insert into order_item values
        ('o_ok', 'li1', 1, 1, null, 0, null),
        ('o_stale', 'li2', 1, 1, null, 0, null),
        ('o_stale', 'removed', 1, 1, null, 0, null),
        ('o_stale', 'li2', 2, 3, null, 0, null),
        ('o_stale', 'li3', 2, 1, null, 0, null),
        ('o_stale', 'deleted', 2, 1, null, 0, '2026-10-10');
      insert into order_line_item values
        ('li1', 'p1', 'A', '', 10), ('li2', 'p2', 'B', '', 10),
        ('li3', 'p3', 'C', '', 10), ('removed', 'removed', 'Removed', '', 100),
        ('deleted', 'deleted', 'Deleted', '', 100);
      insert into cost_sale_snapshot values
        ('o_ok', 'li1', 'p1', 1, 400000000, null, 'Supplier A', null),
        ('o_stale', 'li2', 'p2', 1, 900000000, null, 'Supplier B', null),
        ('o_stale', 'removed', 'removed', 1, 100000000, null, 'Removed supplier', null);
    `)
  }, 300_000)

  afterAll(async () => {
    await sqlDb?.close()
  }, 120_000)

  it.each([
    { price: 50, secondPrice: null, total: 10000, revenues: [5000, 5000] },
    { price: 0, secondPrice: null, total: 5000, revenues: [0, 5000] },
    { price: 0, secondPrice: 0, total: 4, revenues: [2, 2] },
    { price: null, secondPrice: null, total: 15000, revenues: [10000, 5000] },
  ])("weights both profit tables by current price overrides, including zero: $price / $secondPrice", async ({ price, secondPrice, total, revenues }) => {
    const original = { ...facts[0] }
    Object.assign(facts[0], { total_cents: total, refunded_cents: 0 })
    await sqlDb.exec("begin")
    const raw = jest.spyOn(db, "raw").mockImplementation(async (sql: string, bindings: unknown[] = []) => {
      if (sql.includes("from cost_sale_snapshot") || sql.includes("from order_item oi")) {
        return sqlDb.query(sql.replace("?::text[]", "$1::text[]"), bindings)
      }
      return { rows: [] }
    })
    try {
      await sqlDb.exec(`
        update "order" set version = 2 where id = 'o_ok';
        update order_line_item set unit_price = 100 where id = 'li1';
        update order_item set unit_price = 999 where order_id = 'o_ok';
        insert into order_line_item values ('li_override', 'p_override', 'Override', '', 50);
        insert into cost_sale_snapshot values
          ('o_ok', 'li_override', 'p_override', 1, 300000000, null, 'Supplier override', null);
      `)
      await sqlDb.query(`insert into order_item values
        ('o_ok', 'li1', 2, 1, $1, 0, null),
        ('o_ok', 'li_override', 2, 1, $2, 0, null)`, [price, secondPrice])
      const report = await loadProfitReport({ resolve: () => ({}) as never }, { from: "2026-10-01", to: "2026-10-31", include_legacy: true, exclude_testers: false } as never)
      for (const [groups, keys] of [
        [report.by_product, ["p1", "p_override"]],
        [report.by_supplier, ["Supplier A", "Supplier override"]],
      ] as const) {
        expect(keys.map((key) => {
          const group = groups.find((g) => g.key === key)
          return [group?.revenue_cents, group?.profit_cents]
        })).toEqual([[revenues[0], revenues[0] - 400], [revenues[1], revenues[1] - 300]])
        expect(groups.reduce((sum, g) => sum + g.revenue_cents, 0)).toBe(total + 2000)
      }
      expect(report.profit.costed).toEqual({ orders: 1, sales_cents: total })
    } finally {
      await sqlDb.exec("rollback")
      Object.assign(facts[0], original)
      raw.mockRestore()
    }
  }, 120_000)

  it("executes current-line allocation SQL across edited versions and incomplete snapshots", async () => {
    const raw = jest.spyOn(db, "raw").mockImplementation(async (sql: string, bindings: unknown[] = []) => {
      if (sql.includes("from cost_sale_snapshot") || sql.includes("from order_item oi")) {
        return sqlDb.query(sql.replace("?::text[]", "$1::text[]"), bindings)
      }
      return { rows: [] }
    })
    try {
      const report = await loadProfitReport({ resolve: () => ({}) as never }, { from: "2026-10-01", to: "2026-10-31", include_legacy: true, exclude_testers: false } as never)
      expect(report.by_product.map((g) => [g.key, g.units, g.revenue_cents, g.unknown_revenue_cents])).toEqual([
        ["p1", 1, 1000, 0], ["p2", 3, 1500, 1500], ["p3", 1, 500, 500],
      ])
      expect(report.by_supplier.map((g) => [g.key, g.revenue_cents, g.unknown_revenue_cents])).toEqual([
        ["Supplier A", 1000, 0], ["Supplier B", 1500, 1500], ["unknown", 500, 500],
      ])
      expect(report.profit.costed).toEqual({ orders: 1, sales_cents: 1000 })
      expect(report.profit.uncosted.sales_cents).toBe(2000)
    } finally {
      raw.mockRestore()
    }
  }, 120_000)
})
