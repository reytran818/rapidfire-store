import { compareWhenComplete, splitBy } from "../overview"
import { revenueMovements, summarize } from "../summarize"
import { NO_MONEY_DETAIL, type OrderFact, type ReportParams } from "../types"

// Review admin-dashboard-2 findings 1 and 3: delivery revenue follows the Sales report's own money (cash basis: the
// captures and refunds dated in the range), and a net-profit comparison is never made against an incomplete period.

const fact = (over: Partial<OrderFact>): OrderFact => ({
  id: "o",
  number: "1001",
  placed_at: "2026-11-10T20:00:00.000Z",
  day: "2026-11-10",
  status: "pending",
  paid: true,
  total_cents: 10_000,
  refunded_cents: 0,
  method: "cash_app",
  buyer_key: null,
  legacy: false,
  tester: false,
  first_order: false,
  ...NO_MONEY_DETAIL,
  ...over,
})

const ev = (day: string, cents: number) => ({ at: `${day}T20:00:00.000Z`, day, cents })
const nov: ReportParams = { from: "2026-11-01", to: "2026-11-30", include_legacy: true, exclude_testers: true, basis: "cash" }
const dec: ReportParams = { ...nov, from: "2026-12-01", to: "2026-12-31" }

// $100 captured in November, $20 of it refunded in December.
const split = fact({ id: "a", refunded_cents: 2000, captures: [ev("2026-11-10", 10_000)], refunds: [ev("2026-12-03", 2000)] })
const labels = new Map([["a", "Standard Shipping"]])

describe("revenueMovements (cash basis)", () => {
  it("books the capture in its own period and the later refund in the next, refund-only order included", () => {
    expect(revenueMovements([split], nov).map((m) => [m.fact.id, m.revenue_cents, m.booked])).toEqual([["a", 10_000, true]])
    expect(revenueMovements([split], dec).map((m) => [m.fact.id, m.revenue_cents, m.booked])).toEqual([["a", -2000, false]])
  })

  it("sums to the Sales report's revenue and order count on both bases", () => {
    const facts = [
      split,
      fact({ id: "b", captures: [ev("2026-11-12", 5000)], day: "2026-11-12" }),
      fact({ id: "t", tester: true, captures: [ev("2026-11-12", 99_000)] }),
      fact({ id: "d", status: "draft", captures: [ev("2026-11-12", 7000)] }),
      fact({ id: "c", status: "canceled", refunded_cents: 3000, captures: [ev("2026-11-05", 3000)], refunds: [ev("2026-11-06", 3000)] }),
    ]
    for (const params of [nov, dec, { ...nov, basis: "placed" as const }, { ...dec, basis: "placed" as const }]) {
      const s = summarize(facts, params)
      const moves = revenueMovements(facts, params)
      expect(moves.reduce((n, m) => n + m.revenue_cents, 0)).toBe(s.counted.revenue_cents)
      expect(moves.filter((m) => m.booked).length).toBe(s.counted.orders)
    }
  })
})

describe("splitBy over revenue movements", () => {
  it("cash basis: November shows the $100 capture, December the -$20 refund-only order", () => {
    expect(splitBy(revenueMovements([split], nov), labels)).toEqual([
      { key: "Standard Shipping", label: "Standard Shipping", orders: 1, revenue_cents: 10_000, share: 1 },
    ])
    expect(splitBy(revenueMovements([split], dec), labels)).toEqual([
      { key: "Standard Shipping", label: "Standard Shipping", orders: 0, revenue_cents: -2000, share: 0 },
    ])
  })

  it("placed basis: net of all refunds on the placement day, as before", () => {
    const placed = { ...nov, basis: "placed" as const }
    expect(splitBy(revenueMovements([split], placed), labels)).toEqual([
      { key: "Standard Shipping", label: "Standard Shipping", orders: 1, revenue_cents: 8000, share: 1 },
    ])
  })
})

describe("compareWhenComplete", () => {
  it("compares only when the previous period's cost is complete too", () => {
    expect(compareWhenComplete(3000, 1000, true)).toEqual({ change: { current: 3000, previous: 1000, delta: 2000, percent: 200 }, omitted: null })
    expect(compareWhenComplete(3000, 0, false)).toEqual({ change: null, omitted: "previous_cost_incomplete" })
  })
})
