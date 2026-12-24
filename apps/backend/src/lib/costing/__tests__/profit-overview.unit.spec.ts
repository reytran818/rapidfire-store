import { buildProfit, type ProfitLine, type ProfitOrder } from "../profit"
import { groupLinesBy, incompleteProducts, marginLists, profitByBucket } from "../profit-overview"
import { groupProfitLines } from "../profit"

const order = (id: string, day: string, revenue: number, costMicro: number | null, legacy = false): ProfitOrder & { day: string } => ({
  id,
  day,
  revenue_cents: revenue,
  legacy,
  cost: costMicro === null ? { known: false, cost_micro: 0 } as never : ({ known: true, cost_micro: costMicro } as never),
  shipping_charged_cents: 0,
  delivery_cost_cents: 0,
})

describe("profitByBucket", () => {
  it("is buildProfit per bucket and sums to the whole range's gross profit", () => {
    const orders = [order("a", "2026-10-01", 1000, 400_000_000), order("b", "2026-10-02", 2000, 1_500_000_000), order("c", "2026-10-02", 500, null)]
    const series = profitByBucket(orders, [
      { key: "2026-10-01", from: "2026-10-01", to: "2026-10-01" },
      { key: "2026-10-02", from: "2026-10-02", to: "2026-10-02" },
    ])
    expect(series).toEqual([
      { day: "2026-10-01", costed_sales_cents: 1000, gross_profit_cents: 600, uncosted_orders: 0 },
      { day: "2026-10-02", costed_sales_cents: 2000, gross_profit_cents: 500, uncosted_orders: 1 },
    ])
    const whole = buildProfit(orders, { va_micro: 0, other_micro: 0 })
    expect(series.reduce((s, d) => s + d.gross_profit_cents, 0)).toBe(whole.gross_profit_cents)
  })
})

const lines: ProfitLine[] = [
  { key: "p1", title: "Alpha", units: 2, revenue_cents: 1000, cost_micro: 400_000_000 },
  { key: "p2", title: "Beta", units: 1, revenue_cents: 1000, cost_micro: 1_200_000_000 },
  { key: "p3", title: "Gamma", units: 1, revenue_cents: 500, cost_micro: null },
  { key: "p4", title: "Delta", units: 1, revenue_cents: 1000, cost_micro: 100_000_000 },
]

describe("groupLinesBy", () => {
  it("regroups product lines by brand without changing totals and keeps unknown cost apart", () => {
    const brand = (k: string) => ({ p1: "acme", p2: "acme", p3: "zen" } as Record<string, string>)[k] ?? null
    const groups = groupLinesBy(lines, brand, "No brand")
    expect(groups.find((g) => g.key === "acme")).toMatchObject({ revenue_cents: 2000, known_revenue_cents: 2000, cogs_cents: 1600, profit_cents: 400, margin_percent: 20 })
    expect(groups.find((g) => g.key === "zen")).toMatchObject({ unknown_units: 1, unknown_revenue_cents: 500, cogs_cents: 0, margin_percent: null })
    expect(groups.find((g) => g.key === "none")).toMatchObject({ title: "No brand", profit_cents: 900 })
    expect(groups.reduce((s, g) => s + g.revenue_cents, 0)).toBe(3500)
  })
})

describe("marginLists and incompleteProducts", () => {
  const groups = groupProfitLines(lines, Number.POSITIVE_INFINITY)
  it("ranks only products with known-cost sales, never puts one product in both lists, lists money losers", () => {
    const lists = marginLists(groups, 2)
    expect(lists.best.map((g) => g.title)).toEqual(["Delta", "Alpha"])
    expect(lists.worst.map((g) => g.title)).toEqual(["Beta"])
    expect(lists.losing.map((g) => [g.title, g.profit_cents])).toEqual([["Beta", -200]])
    expect([...lists.best, ...lists.worst].some((g) => g.title === "Gamma")).toBe(false)
  })
  it("counts products whose cost is not known", () => {
    expect(incompleteProducts(groups)).toBe(1)
  })
})
