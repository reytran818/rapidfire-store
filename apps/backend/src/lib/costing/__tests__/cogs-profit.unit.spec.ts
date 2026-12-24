import { effectiveLineCost, orderCost, scaleParts } from "../cogs"
import { buildProfit } from "../profit"
import { resolveDeliveryCost, summarizeDelivery } from "../delivery"
import { approxMonthlyMicro, costOverRange, eachDay, summarizeRunning, type OperatingCost } from "../running"

describe("COGS and returns", () => {
  it("returned goods reduce the cost by the returned share", () => {
    expect(effectiveLineCost({ quantity: 4, cost_micro: 4_000_000_000, returned_quantity: 1 })).toBe(3_000_000_000)
    expect(effectiveLineCost({ quantity: 4, cost_micro: 4_000_000_000, returned_quantity: 4 })).toBe(0)
    expect(effectiveLineCost({ quantity: 4, cost_micro: 4_000_000_000, returned_quantity: 0 })).toBe(4_000_000_000)
  })
  it("a refund with no returned goods keeps the cost", () => {
    expect(effectiveLineCost({ quantity: 2, cost_micro: 100, returned_quantity: 0 })).toBe(100)
  })
  it("an unknown line is unknown, not zero", () => {
    expect(effectiveLineCost({ quantity: 1, cost_micro: null, returned_quantity: 0 })).toBeNull()
    const o = orderCost([{ quantity: 1, cost_micro: 5, returned_quantity: 0 }, { quantity: 1, cost_micro: null, returned_quantity: 0 }])
    expect(o).toEqual({ cost_micro: 5, known: false, unknown_lines: 1, lines: 2 })
    expect(orderCost([]).known).toBe(false)
  })
  it("scales the breakdown with the same share", () => {
    const parts = { bulk_micro: 800, materials_micro: 150, labour_micro: 50 }
    expect(scaleParts(parts, { quantity: 2, cost_micro: 1000, returned_quantity: 1 })).toEqual({ bulk_micro: 400, materials_micro: 75, labour_micro: 25 })
  })
})

describe("profit", () => {
  const known = (cost: number) => ({ cost_micro: cost, known: true, unknown_lines: 0, lines: 1 })
  it("computes gross and net on costed sales and reports the rest separately", () => {
    const r = buildProfit(
      [
        { id: "a", revenue_cents: 10_000, legacy: false, cost: known(4_000_000_000), shipping_charged_cents: 1299, delivery_cost_cents: 800 },
        { id: "b", revenue_cents: 5_000, legacy: false, cost: known(1_000_000_000), shipping_charged_cents: 0, delivery_cost_cents: null },
        { id: "c", revenue_cents: 7_000, legacy: false, cost: { cost_micro: 1, known: false, unknown_lines: 1, lines: 2 }, shipping_charged_cents: 0, delivery_cost_cents: 500 },
        { id: "d", revenue_cents: 3_000, legacy: true, cost: null, shipping_charged_cents: 0, delivery_cost_cents: null },
      ],
      { va_micro: 2_000_000_000, other_micro: 500_000_000 }
    )
    expect(r.revenue_cents).toBe(25_000)
    expect(r.costed).toEqual({ orders: 2, sales_cents: 15_000 })
    expect(r.uncosted).toEqual({ orders: 2, sales_cents: 10_000, imported_orders: 1 })
    expect(r.cogs_cents).toBe(5_000)
    expect(r.delivery.cost_cents).toBe(800)
    expect(r.delivery.unknown_orders).toBe(2)
    expect(r.delivery.difference_cents).toBe(1299 - 800)
    expect(r.gross_profit_cents).toBe(15_000 - 5_000 - 800)
    expect(r.gross_margin_percent).toBe(61.3)
    expect(r.running.total_cents).toBe(2_500)
    expect(r.net_profit_cents).toBe(9_200 - 2_500)
    expect(r.incomplete.length).toBe(2)
  })
  it("imported orders are never 100% margin", () => {
    const r = buildProfit([{ id: "d", revenue_cents: 3_000, legacy: true, cost: null, shipping_charged_cents: 0, delivery_cost_cents: null }], { va_micro: 0, other_micro: 0 })
    expect(r.gross_profit_cents).toBe(0)
    expect(r.gross_margin_percent).toBeNull()
    expect(r.uncosted.sales_cents).toBe(3_000)
  })
})

describe("delivery cost", () => {
  const rules = [
    { area: null, option_id: null, cost_cents: 700 },
    { area: "Downtown", option_id: null, cost_cents: 400 },
    { area: null, option_id: "so_exp", cost_cents: 1500 },
    { area: "Downtown", option_id: "so_exp", cost_cents: 1000 },
  ]
  it("override wins, then the most specific rule", () => {
    expect(resolveDeliveryCost({ override_cents: 250, area: "Downtown", option_id: "so_exp", rules })).toEqual({ known: true, cost_cents: 250, source: "override" })
    expect(resolveDeliveryCost({ override_cents: null, area: "downtown", option_id: "so_exp", rules }).cost_cents).toBe(1000)
    expect(resolveDeliveryCost({ override_cents: null, area: "Elsewhere", option_id: "so_exp", rules }).cost_cents).toBe(1500)
    expect(resolveDeliveryCost({ override_cents: null, area: "Downtown", option_id: "so_std", rules }).cost_cents).toBe(400)
    expect(resolveDeliveryCost({ override_cents: null, area: null, option_id: "so_std", rules }).cost_cents).toBe(700)
  })
  it("an override of zero is a known zero; no rule is unknown", () => {
    expect(resolveDeliveryCost({ override_cents: 0, area: null, option_id: null, rules: [] }).cost_cents).toBe(0)
    expect(resolveDeliveryCost({ override_cents: null, area: null, option_id: null, rules: [] })).toEqual({ known: false, cost_cents: null, source: "none" })
  })
  it("summarises charged vs cost with unknowns counted", () => {
    expect(summarizeDelivery([{ charged_cents: 1299, cost_cents: 800 }, { charged_cents: 399, cost_cents: null }])).toEqual({ orders: 2, charged_cents: 1698, cost_cents: 800, unknown_orders: 1, difference_cents: 499 })
  })
})

describe("running costs", () => {
  const va = (over: Partial<OperatingCost>): OperatingCost => ({ id: "x", kind: "va", name: "VA", basis: "monthly", amount: 300_000_000_000, hours_per_week: null, start_date: "2026-01-01", end_date: null, ...over })
  it("a full month of monthly pay sums to exactly the monthly amount", () => {
    expect(costOverRange(va({}), "2026-02-01", "2026-02-28")).toBe(300_000_000_000)
    expect(costOverRange(va({}), "2026-03-01", "2026-03-31")).toBe(300_000_000_000)
  })
  it("a half month is spread by days", () => {
    expect(costOverRange(va({}), "2026-04-01", "2026-04-15")).toBe(150_000_000_000)
  })
  it("weekly, hourly and daily", () => {
    expect(costOverRange(va({ basis: "weekly", amount: 70_000_000_000 }), "2026-04-01", "2026-04-14")).toBe(140_000_000_000)
    // $20/hour x 10 h/week = $200/week = $400 over 14 days
    expect(costOverRange(va({ basis: "hourly", amount: 2_000_000_000, hours_per_week: 10 }), "2026-04-01", "2026-04-14")).toBe(40_000_000_000)
  })
  it("respects start and end dates", () => {
    const c = va({ basis: "daily", amount: 100, start_date: "2026-04-05", end_date: "2026-04-07" })
    expect(costOverRange(c, "2026-04-01", "2026-04-30")).toBe(300)
    expect(costOverRange(c, "2026-05-01", "2026-05-30")).toBe(0)
  })
  it("percent of sales (basis points) uses revenue", () => {
    const fee = va({ kind: "other", basis: "percent_of_sales", amount: 290 }) // 2.9%
    expect(costOverRange(fee, "2026-04-01", "2026-04-30", 100_000)).toBe(2_900_000_000) // 2.9% of $1000 = $29 = 2.9e9 micro-cents
  })
  it("about a month of each basis", () => {
    expect(approxMonthlyMicro({ basis: "monthly", amount: 300, hours_per_week: null })).toBe(300)
    expect(approxMonthlyMicro({ basis: "weekly", amount: 120, hours_per_week: null })).toBe(520)
    // $12/hour x 20 h/week x 52 / 12 = $1040
    expect(approxMonthlyMicro({ basis: "hourly", amount: 1_200_000_000, hours_per_week: 20 })).toBe(104_000_000_000)
    expect(approxMonthlyMicro({ basis: "percent_of_sales", amount: 290, hours_per_week: null })).toBeNull()
  })

  it("summarises by kind", () => {
    const s = summarizeRunning([va({ basis: "daily", amount: 10 }), va({ id: "y", kind: "other", basis: "daily", amount: 5 })], "2026-04-01", "2026-04-02", 0)
    expect(s.va_micro).toBe(20)
    expect(s.other_micro).toBe(10)
    expect(eachDay("2026-04-01", "2026-04-03")).toHaveLength(3)
  })
})

import { groupProfitLines } from "../profit"
describe("profit groups", () => {
  it("groups by key, keeps unknown lines apart and never counts them as zero cost", () => {
    const rows = groupProfitLines([
      { key: "farm-a", title: "Farm A", units: 2, revenue_cents: 5000, cost_micro: 2_000_000_000 },
      { key: "farm-a", title: "Farm A", units: 1, revenue_cents: 2500, cost_micro: null },
      { key: "farm-b", title: "Farm B", units: 1, revenue_cents: 4000, cost_micro: 1_000_000_000 },
    ])
    // equal profit: the larger revenue lists first
    expect(rows[0]).toMatchObject({ key: "farm-a", revenue_cents: 7500, known_revenue_cents: 5000, cogs_cents: 2000, profit_cents: 3000, margin_percent: 60, unknown_units: 1, unknown_revenue_cents: 2500 })
    expect(rows[1]).toMatchObject({ key: "farm-b", profit_cents: 3000, margin_percent: 75 })
  })
})

describe("snapshotsCoverLines", () => {
  const { snapshotsCoverLines } = require("../cogs")
  it("accepts an exact match", () => {
    expect(snapshotsCoverLines([{ line_item_id: "a", quantity: 2 }, { line_item_id: "b", quantity: 1 }], [{ line_item_id: "b", quantity: 1 }, { line_item_id: "a", quantity: 2 }])).toBe(true)
  })
  it("rejects a line with no snapshot (run stopped midway or line added later)", () => {
    expect(snapshotsCoverLines([{ line_item_id: "a", quantity: 2 }, { line_item_id: "b", quantity: 1 }], [{ line_item_id: "a", quantity: 2 }])).toBe(false)
  })
  it("rejects a changed quantity", () => {
    expect(snapshotsCoverLines([{ line_item_id: "a", quantity: 3 }], [{ line_item_id: "a", quantity: 2 }])).toBe(false)
  })
  it("rejects a snapshot of a line that is gone, and empty orders", () => {
    expect(snapshotsCoverLines([{ line_item_id: "a", quantity: 1 }], [{ line_item_id: "z", quantity: 1 }])).toBe(false)
    expect(snapshotsCoverLines([], [])).toBe(false)
  })
})

describe("profit completeness", () => {
  const known = { cost_micro: 1_000_000, known: true, unknown_lines: 0, lines: 1 }
  it("is complete only when every order is costed and has a delivery cost", () => {
    const running = { va_micro: 0, other_micro: 0 }
    const a = { id: "a", revenue_cents: 1000, legacy: false, cost: known, shipping_charged_cents: 0, delivery_cost_cents: 0 }
    expect(buildProfit([a], running).complete).toBe(true)
    expect(buildProfit([{ ...a, delivery_cost_cents: null }], running).complete).toBe(false)
    expect(buildProfit([a, { ...a, id: "b", cost: null }], running).complete).toBe(false)
  })
})
