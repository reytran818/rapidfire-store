import { profitRanking } from "../profit-overview"
import type { ProfitLine } from "../profit"

// Review admin-dashboard-2 finding 5: a group with no known-cost line has an unknown profit, never $0, so it is not ranked.

const line = (key: string, revenue: number, costMicro: number | null, units = 1): ProfitLine => ({ key, title: key.toUpperCase(), units, revenue_cents: revenue, cost_micro: costMicro })

describe("profitRanking", () => {
  it("keeps wholly unknown-cost groups out of the ranking and lists them apart, before the limit", () => {
    const lines = [
      ...Array.from({ length: 8 }, (_, i) => line(`u${i}`, 1000, null)),
      line("loss", 1000, 1_500_000_000), // $15 cost on $10 sales: -$5
      line("win", 1000, 400_000_000),
    ]
    const r = profitRanking(lines, 8)
    expect(r.ranked.map((g) => g.key)).toEqual(["win", "loss"])
    expect(r.cost_unknown.map((g) => g.key)).toHaveLength(8)
    expect(r.cost_unknown.every((g) => g.known_revenue_cents === 0)).toBe(true)
  })

  it("keeps a known-cost, fully refunded loss (no sales left, cost kept) in the ranking", () => {
    const r = profitRanking([line("refunded", 0, 600_000_000, 0), line("u", 500, null)], 8)
    expect(r.ranked.map((g) => [g.key, g.profit_cents])).toEqual([["refunded", -600]])
    expect(r.cost_unknown.map((g) => g.key)).toEqual(["u"])
  })

  it("ranks a partly known group on its known part", () => {
    const r = profitRanking([line("p", 1000, 200_000_000), line("p", 500, null)], 8)
    expect(r.ranked).toHaveLength(1)
    expect(r.ranked[0]).toMatchObject({ key: "p", known_revenue_cents: 1000, unknown_revenue_cents: 500, profit_cents: 800 })
    expect(r.cost_unknown).toEqual([])
  })
})
