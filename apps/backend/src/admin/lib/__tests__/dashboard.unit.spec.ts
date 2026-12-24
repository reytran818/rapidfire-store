import { readFileSync } from "node:fs"
import { join } from "node:path"
import { barRect, dollars, dollarsShort, dollarsWhole, niceTicks, percent, rangeLabel, revenueSub, trendOf, type Overview } from "../dashboard-api"
import { kpiCards, kpiColumns } from "../dashboard-cards"

const change = (current: number, previous: number) => ({ current, previous, delta: current - previous, percent: previous ? Math.round(((current - previous) * 1000) / Math.abs(previous)) / 10 : null })

const base = (): Overview =>
  ({
    kpis: {
      revenue: change(123456, 100000),
      orders: change(10, 8),
      aov: change(12346, 12500),
      units: change(30, 20),
      refunds: change(500, 0),
      new_customers: change(4, 4),
      returning_customers: change(6, 4),
    },
    summary: { counted: { refunded_cents: 0, gross_cents: 123456 }, refunds: { orders: 1 } },
    conversion: { visitors: 0, buyers: 0, percent: null, previous_percent: null },
  }) as unknown as Overview

const profit = (over: Record<string, unknown> = {}) => ({
  available: true,
  gross_profit_cents: 40000,
  gross_profit: change(40000, 30000),
  gross_comparison_omitted: null,
  gross_margin_percent: 40,
  previous_gross_margin_percent: 38,
  costed: { orders: 9, sales_cents: 100000 },
  uncosted: { orders: 1, sales_cents: 23456, imported_orders: 0 },
  complete: false,
  incomplete_products: 2,
  net: { visible: false, reason: "cost_incomplete" },
  ...over,
})

describe("dashboard formatting", () => {
  it("formats money, short axis money and percent consistently", () => {
    expect(dollars(123456)).toBe("$1,234.56")
    expect(dollarsWhole(123456)).toBe("$1,235")
    expect(dollarsShort(1_234_500)).toBe("$12k")
    expect(dollarsShort(123_450)).toBe("$1.2k")
    expect(dollarsShort(250_000_000)).toBe("$2.5M")
    expect(dollarsShort(-50_000)).toBe("-$500")
    expect(percent(12.345)).toBe("12.3%")
    expect(percent(null)).toBe("–")
  })
  it("describes a change in words, never as a percent against zero, refunds rising is bad", () => {
    expect(trendOf(change(150, 100))).toEqual({ direction: "up", text: "+50.0%", good: true })
    expect(trendOf(change(50, 100))).toEqual({ direction: "down", text: "-50.0%", good: false })
    expect(trendOf(change(5, 0))).toEqual({ direction: "new", text: "New this period", good: null })
    expect(trendOf(change(0, 0)).text).toBe("No change")
    expect(trendOf(change(200, 100), false).good).toBe(false)
  })
  it("labels ranges", () => {
    expect(rangeLabel({ from: "2026-11-06", to: "2026-12-05" })).toBe("Nov 6 to Dec 5, 2026")
    expect(rangeLabel({ from: "2026-12-05", to: "2026-12-05" })).toBe("Dec 5, 2026")
    expect(rangeLabel({ from: "2025-12-30", to: "2026-01-02" })).toBe("Dec 30, 2025 to Jan 2, 2026")
  })
})

describe("kpiCards", () => {
  it("shows no profit card at all without a profit object (staff without costs.view), so there is no empty slot", () => {
    const ids = kpiCards(base()).map((c) => c.id)
    expect(ids).toEqual(["revenue", "orders", "aov", "units", "new_customers", "returning_customers", "refunds"])
    expect(JSON.stringify(kpiCards(base()))).not.toMatch(/profit|margin|cost/i)
  })
  it("shows gross profit with no comparison, and says why, when the previous period's cost is incomplete", () => {
    const cards = kpiCards({ ...base(), profit: profit({ gross_profit: null, previous_gross_margin_percent: null, gross_comparison_omitted: "previous_cost_incomplete" }) } as never)
    const gross = cards.find((c) => c.id === "gross_profit")!
    expect(gross.value).toBe("$400")
    expect(gross.change).toBeUndefined()
    expect(gross.detail).toBe("40.0% margin on $1,000 of sales with known cost. No comparison: the previous period's cost is incomplete")
  })
  it("adds gross profit and a net profit card that says why it is not shown while cost is incomplete", () => {
    const cards = kpiCards({ ...base(), profit: profit() } as never)
    expect(cards.map((c) => c.id).slice(0, 6)).toEqual(["revenue", "orders", "aov", "units", "gross_profit", "net_profit"])
    const net = cards.find((c) => c.id === "net_profit")!
    expect(net.value).toBe("Not shown")
    expect(net.detail).toBe("Cost incomplete for 2 products")
    expect(net.href).toBe("/product-costs")
    expect(cards.find((c) => c.id === "gross_profit")?.detail).toBe("40.0% margin on $1,000 of sales with known cost")
  })
  it("shows net profit only when the server sent it", () => {
    const cards = kpiCards({ ...base(), profit: profit({ complete: true, net: { visible: true, running_cents: 5000, net_profit_cents: 35000, net_profit: change(35000, 20000), comparison_omitted: null, net_margin_percent: 35 } }) } as never)
    expect(cards.find((c) => c.id === "net_profit")).toMatchObject({ value: "$350", detail: "35.0% after $50 running costs" })
  })
  it("never puts profit on the cash basis (the server sends available: false)", () => {
    expect(kpiCards({ ...base(), profit: { available: false, reason: "placed_basis_only" } } as never).some((c) => /profit/.test(c.id))).toBe(false)
  })
  it("treats rising refunds as worse", () => {
    expect(kpiCards(base()).find((c) => c.id === "refunds")?.higherIsBetter).toBe(false)
  })
})

describe("niceTicks", () => {
  it("always reaches at least the largest value and the smallest (negative) one", () => {
    for (const [max, min] of [[61234, 0], [60000, -5000], [1, 0], [999999, -123], [2500, 0]]) {
      const t = niceTicks(max, min)
      expect(t[t.length - 1]).toBeGreaterThanOrEqual(max)
      expect(t[0]).toBeLessThanOrEqual(Math.min(0, min))
      expect(t.length).toBeGreaterThanOrEqual(2)
      expect(t.length).toBeLessThanOrEqual(8)
    }
    expect(niceTicks(61234)).toEqual([0, 20000, 40000, 60000, 80000])
  })
})

describe("kpiColumns", () => {
  it("picks a wide-screen column count that leaves no lone card on the last row", () => {
    expect(kpiColumns(7)).toBe(4) // sales only: 4 + 3
    expect(kpiColumns(8)).toBe(4) // sales only with conversion
    expect(kpiColumns(9)).toBe(3) // with profit: 3 x 3
    expect(kpiColumns(10)).toBe(5) // with profit and conversion: 5 x 2
    for (let n = 4; n <= 12; n++) expect(n % kpiColumns(n)).not.toBe(1)
  })
})

describe("dashboard page wiring", () => {
  const page = readFileSync(join(__dirname, "../../routes/dashboard/page.tsx"), "utf8")
  it("makes one overview request per period and never a per-order request", () => {
    expect(page.match(/getOverview\(/g)?.length).toBe(1)
    expect(page).not.toMatch(/\/admin\/orders|getSales|getDashboard/)
  })
  it("draws profit panels only from the server's profit object", () => {
    expect(page).toMatch(/const profit = data\?\.profit && data\.profit\.available \? data\.profit : null/)
    expect(page).toMatch(/\{profit && \(/)
  })
})

describe("barRect (review finding 2: negative revenue bars)", () => {
  // y axis: 0 at pixel 100, 1 cent = 1 pixel, larger values higher on screen.
  const y = (v: number) => 100 - v
  it("draws a positive bar up from zero", () => {
    expect(barRect(40, y)).toEqual({ y: 60, height: 40 })
  })
  it("draws nothing for zero", () => {
    expect(barRect(0, y)).toEqual({ y: 100, height: 0 })
  })
  it("draws a negative day below zero by its absolute distance, never a vanished bar", () => {
    expect(barRect(-20, y)).toEqual({ y: 100, height: 20 })
  })
  it("keeps a tiny non-zero value visible (2px) on either side of zero", () => {
    expect(barRect(0.5, y)).toEqual({ y: 98, height: 2 })
    expect(barRect(-0.5, y)).toEqual({ y: 100, height: 2 })
  })
})

describe("revenueSub (review finding 4: category share)", () => {
  it("uses the server's share over all categories, never a total of the eight shown", () => {
    // Nine categories at $100 each: the server sends share 1/9 for each of the eight it returns.
    const nine = Array.from({ length: 8 }, (_, i) => ({ key: `c${i}`, title: `C${i}`, units: 1, revenue_cents: 10_000, share: 1 / 9 }))
    expect(nine.map(revenueSub)).toEqual(Array(8).fill("1 units · 11.1%"))
  })
  it("the page passes no client-side total to the ranked cards", () => {
    const page = readFileSync(join(__dirname, "../../routes/dashboard/page.tsx"), "utf8")
    const charts = readFileSync(join(__dirname, "../../components/dashboard/charts.tsx"), "utf8")
    expect(page).not.toMatch(/lineTotal|total=\{/)
    expect(charts).not.toMatch(/revenueRows = \(groups: RevenueGroup\[\], total/)
  })
})

describe("net profit card (review finding 3)", () => {
  it("shows the current net profit without a comparison, and says why, when the previous period's cost is incomplete", () => {
    const cards = kpiCards({
      ...base(),
      profit: profit({ complete: true, net: { visible: true, running_cents: 5000, net_profit_cents: 35000, net_profit: null, comparison_omitted: "previous_cost_incomplete", net_margin_percent: 35 } }),
    } as never)
    const net = cards.find((c) => c.id === "net_profit")!
    expect(net.value).toBe("$350")
    expect(net.change).toBeUndefined()
    expect(net.detail).toMatch(/No comparison: the previous period's cost is incomplete/)
  })
})

