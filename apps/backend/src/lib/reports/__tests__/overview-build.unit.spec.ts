import { NO_MONEY_DETAIL, type OrderFact } from "../types"

const fact = (over: Partial<OrderFact>): OrderFact => ({
  id: "o",
  number: "1001",
  placed_at: "2026-12-04T20:00:00.000Z",
  day: "2026-12-04",
  status: "pending",
  paid: true,
  total_cents: 1000,
  refunded_cents: 0,
  method: "cash_app",
  buyer_key: "c:1",
  legacy: false,
  tester: false,
  first_order: true,
  ...NO_MONEY_DETAIL,
  ...over,
})

const facts: OrderFact[] = [
  fact({ id: "o1", number: "1001", total_cents: 5000 }),
  fact({ id: "o2", number: "1002", total_cents: 3000, refunded_cents: 500, first_order: false, buyer_key: "c:2" }),
  fact({ id: "o_prev", number: "900", day: "2026-11-01", placed_at: "2026-11-01T20:00:00.000Z", total_cents: 2000 }),
  fact({ id: "o_test", number: "1003", total_cents: 99_000, tester: true }),
  // $100 captured on Nov 10 (outside every range below), $20 refunded on Dec 3 (inside the last 7 days).
  fact({
    id: "o_cash",
    number: "800",
    day: "2026-11-10",
    placed_at: "2026-11-10T20:00:00.000Z",
    total_cents: 10_000,
    refunded_cents: 2000,
    captures: [{ at: "2026-11-10T20:00:00.000Z", day: "2026-11-10", cents: 10_000 }],
    refunds: [{ at: "2026-12-03T20:00:00.000Z", day: "2026-12-03", cents: 2000 }],
  }),
]

const shippingIds: string[] = []
jest.mock("../facts", () => ({
  cachedOrderFacts: async () => facts,
  freshOrderFacts: async () => facts,
  loadTopLines: async (_db: unknown, ids: string[]) => ({
    products: ids.includes("o1") ? [{ key: "p1", title: "Alpha", units: 3, revenue_cents: 6000 }, { key: "p2", title: "Beta", units: 1, revenue_cents: 2000 }] : [{ key: "p1", title: "Alpha", units: 1, revenue_cents: 2000 }],
    variants: [],
  }),
}))
jest.mock("../overview-load", () => ({
  loadProductDimensions: async () => new Map([["p1", { brand: "acme", category: "Flower" }]]),
  loadShippingLabels: async (_db: unknown, ids: string[]) => {
    shippingIds.push(...ids)
    return new Map([["o1", "Standard Shipping"], ["o_cash", "Standard Shipping"]])
  },
  loadVisitorTotals: async () => ({ visitors: 0, buyers: 0 }),
}))
jest.mock("../../inventory/low-stock/run", () => ({
  loadStockRows: async () => ({ rows: [{ product_id: "p2", state: "out", available: 0, unit: "unit" }], default_threshold: 5 }),
}))
jest.mock("../../inventory/settle", () => ({ dbOf: () => ({}) }))
const profitData = {
  orders: [
    { id: "o1", day: "2026-12-04", revenue_cents: 5000, legacy: false, cost: { known: true, cost_micro: 2_000_000_000, unknown_lines: 0, lines: 1 }, shipping_charged_cents: 0, delivery_cost_cents: 0 },
    { id: "o2", day: "2026-12-04", revenue_cents: 2500, legacy: false, cost: { known: false, cost_micro: 0, unknown_lines: 1, lines: 1 }, shipping_charged_cents: 0, delivery_cost_cents: 0 },
  ],
  running: { va_micro: 0, other_micro: 100_000_000, lines: [] },
  cogs_breakdown: { materials_cents: 0, labour_cents: 0, bulk_cents: 0 },
  product_lines: [
    { key: "p1", title: "Alpha", units: 3, revenue_cents: 5000, cost_micro: 2_000_000_000 },
    { key: "p2", title: "Beta", units: 1, revenue_cents: 2500, cost_micro: null },
  ],
  supplier_lines: [],
}
const loadProfitData = jest.fn(async () => profitData)
jest.mock("../../costing/profit-report", () => ({ loadProfitData: (...args: unknown[]) => (loadProfitData as any)(...args) }))

import { buildOverview, OverviewQuerySchema } from "../overview-build"
import { summarize } from "../summarize"

const NOW = Date.parse("2026-12-05T20:00:00.000Z")
const scope = { resolve: () => ({}) as never }
const query = (over: Record<string, string> = {}) => OverviewQuerySchema.parse({ period: "last_7_days", ...over })
const COST_WORDS = /cost|profit|margin|cogs|supplier/i

beforeEach(() => {
  loadProfitData.mockClear()
  shippingIds.length = 0
})

describe("buildOverview", () => {
  it("matches the Sales report's summarize for the same period and compares with the period before", async () => {
    const body = await buildOverview(scope, query(), { seesCost: false, seesPay: false }, NOW)
    const sales = summarize(facts, { from: "2026-11-29", to: "2026-12-05", include_legacy: true, exclude_testers: true, basis: "placed" })
    expect(body.range).toEqual({ from: "2026-11-29", to: "2026-12-05" })
    expect(body.previous_range).toEqual({ from: "2026-11-22", to: "2026-11-28" })
    expect(body.kpis.revenue.current).toBe(sales.counted.revenue_cents)
    expect(body.kpis.revenue.current).toBe(7500)
    expect(body.kpis.orders.current).toBe(2)
    expect(body.kpis.aov.current).toBe(sales.counted.aov_cents)
    expect(body.kpis.refunds.current).toBe(500)
    expect(body.kpis.units).toMatchObject({ current: 4, previous: 1 })
    expect(body.kpis.new_customers.current).toBe(sales.customers.new_orders)
    expect(body.large_orders.map((o) => o.number)).toEqual(["1001", "1002"])
    expect(body.best_sellers_low_stock.map((r) => r.product_id)).toEqual(["p2"])
    expect(body.conversion.percent).toBeNull()
  })

  it("returns no cost, profit or margin field, and loads no cost data, without costs.view", async () => {
    const body = await buildOverview(scope, query(), { seesCost: false, seesPay: false }, NOW)
    expect("profit" in body).toBe(false)
    expect(JSON.stringify(body)).not.toMatch(COST_WORDS)
    expect(loadProfitData).not.toHaveBeenCalled()
  })

  it("adds gross profit on costed sales for costs.view, never net profit or running costs without costs.pay_view", async () => {
    const body: any = await buildOverview(scope, query(), { seesCost: true, seesPay: false }, NOW)
    expect(body.profit.available).toBe(true)
    expect(body.profit.gross_profit_cents).toBe(3000)
    expect(body.profit.gross_margin_percent).toBe(60)
    expect(body.profit.incomplete_products).toBe(1)
    expect(body.profit.net).toEqual({ visible: false, reason: "needs_pay_view" })
    expect(JSON.stringify(body.profit)).not.toMatch(/running|va_|pay\b/)
    expect(body.profit.margin_by_category.map((g: any) => g.title)).toEqual(["Flower"])
  })

  it("never shows a net profit while any order's cost is unknown, even with costs.pay_view", async () => {
    const body: any = await buildOverview(scope, query(), { seesCost: true, seesPay: true }, NOW)
    expect(body.profit.net).toEqual({ visible: false, reason: "cost_incomplete" })
  })

  it("shows net profit after running costs when cost is complete and the caller may see pay", async () => {
    loadProfitData.mockImplementation(async () => ({ ...profitData, orders: [profitData.orders[0]], product_lines: [profitData.product_lines[0]] }))
    const body: any = await buildOverview(scope, query(), { seesCost: true, seesPay: true }, NOW)
    expect(body.profit.net.visible).toBe(true)
    expect(body.profit.net.net_profit_cents).toBe(3000 - 100)
    loadProfitData.mockImplementation(async () => profitData)
  })

  it("says profit is placement-basis only on the cash basis instead of a number", async () => {
    const body: any = await buildOverview(scope, query({ basis: "cash" }), { seesCost: true, seesPay: true }, NOW)
    expect(body.profit).toEqual({ available: false, reason: "placed_basis_only" })
    expect(loadProfitData).not.toHaveBeenCalled()
  })

  it("cash basis: delivery revenue is the money moved in the range, a refund-only order included (sums to Sales)", async () => {
    const body: any = await buildOverview(scope, query({ basis: "cash" }), { seesCost: false, seesPay: false }, NOW)
    expect(shippingIds).toContain("o_cash")
    const std = body.delivery.find((r: any) => r.label === "Standard Shipping")
    expect(std).toMatchObject({ orders: 0, revenue_cents: -2000 })
    const total = body.delivery.reduce((n: number, r: any) => n + r.revenue_cents, 0)
    expect(total).toBe(body.summary.counted.revenue_cents)
  })

  it("omits the net-profit comparison when the previous period's cost is incomplete, and says why", async () => {
    const complete = { ...profitData, orders: [profitData.orders[0]], product_lines: [profitData.product_lines[0]] }
    const incomplete = { ...profitData, orders: [profitData.orders[1]], product_lines: [profitData.product_lines[1]], running: { va_micro: 0, other_micro: 0, lines: [] } }
    loadProfitData.mockImplementationOnce(async () => complete).mockImplementationOnce(async () => incomplete)
    const body: any = await buildOverview(scope, query(), { seesCost: true, seesPay: true }, NOW)
    expect(body.profit.net.visible).toBe(true)
    expect(body.profit.net.net_profit_cents).toBe(3000 - 100)
    expect(body.profit.net.net_profit).toBeNull()
    expect(body.profit.net.comparison_omitted).toBe("previous_cost_incomplete")
    expect(JSON.stringify(body.profit.net)).not.toMatch(/previous"/)
  })

  it("omits the gross-profit comparison when the previous period's cost is incomplete, and says why", async () => {
    const complete = { ...profitData, orders: [profitData.orders[0]], product_lines: [profitData.product_lines[0]] }
    const incomplete = { ...profitData, orders: [profitData.orders[1]], product_lines: [profitData.product_lines[1]], running: { va_micro: 0, other_micro: 0, lines: [] } }
    loadProfitData.mockImplementationOnce(async () => complete).mockImplementationOnce(async () => incomplete)
    const body: any = await buildOverview(scope, query(), { seesCost: true, seesPay: false }, NOW)
    expect(body.profit.gross_profit_cents).toBe(3000)
    expect(body.profit.gross_profit).toBeNull()
    expect(body.profit.previous_gross_margin_percent).toBeNull()
    expect(body.profit.gross_comparison_omitted).toBe("previous_cost_incomplete")
  })

  it("compares gross profit when the previous period is cost-complete", async () => {
    const complete = { ...profitData, orders: [profitData.orders[0]], product_lines: [profitData.product_lines[0]] }
    loadProfitData.mockImplementation(async () => complete)
    const body: any = await buildOverview(scope, query(), { seesCost: true, seesPay: false }, NOW)
    expect(body.profit.gross_profit).toMatchObject({ current: 3000, previous: 3000 })
    expect(body.profit.gross_profit_cents).toBe(3000)
    expect(body.profit.gross_comparison_omitted).toBeNull()
    loadProfitData.mockImplementation(async () => profitData)
  })

  it("compares net profit when both periods are cost-complete", async () => {
    const complete = { ...profitData, orders: [profitData.orders[0]], product_lines: [profitData.product_lines[0]] }
    loadProfitData.mockImplementation(async () => complete)
    const body: any = await buildOverview(scope, query(), { seesCost: true, seesPay: true }, NOW)
    expect(body.profit.net.net_profit).toMatchObject({ current: 2900, previous: 2900 })
    expect(body.profit.net.comparison_omitted).toBeNull()
    loadProfitData.mockImplementation(async () => profitData)
  })

  it("never ranks a wholly unknown-cost product, brand or category as $0 profit; lists it as cost unknown", async () => {
    const body: any = await buildOverview(scope, query(), { seesCost: true, seesPay: false }, NOW)
    expect(body.profit.top_products.map((g: any) => g.key)).toEqual(["p1"])
    expect(body.profit.cost_unknown.products.map((g: any) => g.key)).toEqual(["p2"])
    expect(body.profit.top_brands.map((g: any) => g.title)).toEqual(["Acme"])
    expect(body.profit.cost_unknown.brands.map((g: any) => g.title)).toEqual(["No brand"])
    expect(body.profit.top_categories.map((g: any) => g.title)).toEqual(["Flower"])
    expect(body.profit.cost_unknown.categories.map((g: any) => g.title)).toEqual(["No category"])
  })
})
