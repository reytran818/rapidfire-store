import {
  bestSellersLowStock,
  bucketDays,
  compare,
  conversion,
  groupTopRows,
  laWeekdayHour,
  largeOrders,
  mondayOf,
  nameBrands,
  orderHeat,
  periodRange,
  previousRange,
  splitBy,
} from "../overview"
import { revenueMovements } from "../summarize"
import { NO_MONEY_DETAIL, type OrderFact } from "../types"

const fact = (over: Partial<OrderFact>): OrderFact => ({
  id: "o",
  number: "1001",
  placed_at: "2026-10-10T20:00:00.000Z",
  day: "2026-10-10",
  status: "pending",
  paid: true,
  total_cents: 1000,
  refunded_cents: 0,
  method: "cash_app",
  buyer_key: null,
  legacy: false,
  tester: false,
  first_order: false,
  ...NO_MONEY_DETAIL,
  ...over,
})

describe("periodRange and previousRange", () => {
  const today = "2026-12-05"
  it("resolves the presets on Los Angeles days", () => {
    expect(periodRange("today", today)).toEqual({ from: today, to: today })
    expect(periodRange("last_7_days", today)).toEqual({ from: "2026-11-29", to: today })
    expect(periodRange("last_30_days", today)).toEqual({ from: "2026-11-06", to: today })
    expect(periodRange("this_month", today)).toEqual({ from: "2026-12-01", to: today })
    expect(periodRange("last_month", today)).toEqual({ from: "2026-11-01", to: "2026-11-30" })
    expect(periodRange("last_month", "2026-03-15")).toEqual({ from: "2026-02-01", to: "2026-02-28" })
    expect(periodRange("last_month", "2027-01-02")).toEqual({ from: "2026-12-01", to: "2026-12-31" })
    expect(periodRange("custom", today, { from: "2026-10-01", to: "2026-10-31" })).toEqual({ from: "2026-10-01", to: "2026-10-31" })
  })
  it("compares with the same number of days immediately before", () => {
    expect(previousRange({ from: "2026-12-05", to: "2026-12-05" })).toEqual({ from: "2026-12-04", to: "2026-12-04" })
    expect(previousRange({ from: "2026-11-29", to: "2026-12-05" })).toEqual({ from: "2026-11-22", to: "2026-11-28" })
    expect(previousRange({ from: "2026-11-01", to: "2026-11-30" })).toEqual({ from: "2026-10-02", to: "2026-10-31" })
  })
})

describe("compare", () => {
  it("gives the change and a one-decimal percent, never a percent against zero", () => {
    expect(compare(150, 100)).toEqual({ current: 150, previous: 100, delta: 50, percent: 50 })
    expect(compare(50, 150)).toEqual({ current: 50, previous: 150, delta: -100, percent: -66.7 })
    expect(compare(10, 0).percent).toBeNull()
    expect(compare(0, 0)).toEqual({ current: 0, previous: 0, delta: 0, percent: null })
    expect(compare(-50, -100).percent).toBe(50)
  })
})

describe("bucketDays", () => {
  const days = Array.from({ length: 60 }, (_, i) => {
    const day = new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10)
    return { day, orders: 1, revenue_cents: 100 }
  })
  it("keeps days up to 45 and sums Monday weeks above, without losing a cent", () => {
    expect(bucketDays(days.slice(0, 30)).granularity).toBe("day")
    const weekly = bucketDays(days)
    expect(weekly.granularity).toBe("week")
    expect(weekly.points.reduce((s, p) => s + p.revenue_cents, 0)).toBe(6000)
    expect(weekly.points.reduce((s, p) => s + p.orders, 0)).toBe(60)
    expect(weekly.points[0]).toMatchObject({ key: "2026-09-28", from: "2026-10-01", to: "2026-10-04", orders: 4 })
    expect(weekly.points[1]).toMatchObject({ key: "2026-10-05", from: "2026-10-05", to: "2026-10-11", orders: 7 })
  })
  it("finds the Monday of a day", () => {
    expect(mondayOf("2026-12-05")).toBe("2026-11-30")
    expect(mondayOf("2026-11-30")).toBe("2026-11-30")
    expect(mondayOf("2026-12-06")).toBe("2026-11-30")
  })
})

describe("orderHeat", () => {
  it("reads weekday and hour on the Los Angeles clock, across daylight saving", () => {
    // 2026-12-05 03:30 UTC = Friday 19:30 PST
    expect(laWeekdayHour("2026-12-05T03:30:00.000Z")).toEqual({ weekday: 4, hour: 19 })
    // 2026-07-01 07:00 UTC = Wednesday 00:00 PDT
    expect(laWeekdayHour("2026-07-01T07:00:00.000Z")).toEqual({ weekday: 2, hour: 0 })
  })
  it("counts each order once in its cell and totals rows and columns", () => {
    const heat = orderHeat([{ placed_at: "2026-12-05T03:30:00.000Z" }, { placed_at: "2026-12-05T03:10:00.000Z" }, { placed_at: "2026-07-01T07:00:00.000Z" }])
    expect(heat.grid[4][19]).toBe(2)
    expect(heat.grid[2][0]).toBe(1)
    expect(heat.max).toBe(2)
    expect(heat.by_weekday.reduce((s, n) => s + n, 0)).toBe(3)
    expect(heat.by_hour[19]).toBe(2)
  })
})

describe("groupTopRows", () => {
  it("groups product rows by brand or category, with a None group and shares", () => {
    const rows = [
      { key: "p1", title: "A", units: 2, revenue_cents: 600 },
      { key: "p2", title: "B", units: 1, revenue_cents: 300 },
      { key: "title:x", title: "X", units: 1, revenue_cents: 100 },
    ]
    const dims = new Map([
      ["p1", { brand: "acme", category: "Flower" }],
      ["p2", { brand: "acme", category: "Vapes" }],
    ])
    expect(groupTopRows(rows, dims, "brand")).toEqual([
      { key: "acme", title: "acme", units: 3, revenue_cents: 900, share: 0.9 },
      { key: "none", title: "No brand", units: 1, revenue_cents: 100, share: 0.1 },
    ])
    expect(groupTopRows(rows, dims, "category").map((g) => g.title)).toEqual(["Flower", "Vapes", "No category"])
  })
})

describe("nameBrands", () => {
  it("shows the catalog's brand name, else a tidied slug, and leaves categories and missing brands alone", () => {
    const dims = new Map([
      ["p1", { brand: "rare-jars", category: "Flower" }],
      ["p2", { brand: "acme-co", category: null }],
      ["p3", { brand: null, category: "Vapes" }],
    ])
    const named = nameBrands(dims, { "rare-jars": "RARE Jars" })
    expect(named.get("p1")).toEqual({ brand: "RARE Jars", category: "Flower" })
    expect(named.get("p2")).toEqual({ brand: "Acme Co", category: null })
    expect(named.get("p3")).toEqual({ brand: null, category: "Vapes" })
    expect(dims.get("p1")?.brand).toBe("rare-jars")
  })
})

describe("largeOrders, splitBy, conversion", () => {
  it("lists the biggest orders by number only", () => {
    const list = largeOrders([fact({ id: "a", number: "1", total_cents: 500 }), fact({ id: "b", number: "2", total_cents: 9000, refunded_cents: 1000 })], 1)
    expect(list).toEqual([{ id: "b", number: "2", day: "2026-10-10", total_cents: 9000, revenue_cents: 8000, method: "cash_app", legacy: false }])
    expect(JSON.stringify(list)).not.toMatch(/email|name|buyer/)
  })
  it("splits orders by label with a Not recorded bucket", () => {
    const facts = [fact({ id: "a" }), fact({ id: "b" }), fact({ id: "c", refunded_cents: 400 })]
    const moves = revenueMovements(facts, { from: "2026-10-01", to: "2026-10-31", include_legacy: true, exclude_testers: true, basis: "placed" })
    const rows = splitBy(moves, new Map([["a", "Standard Shipping"], ["b", "Standard Shipping"]]))
    expect(rows).toEqual([
      { key: "Standard Shipping", label: "Standard Shipping", orders: 2, revenue_cents: 2000, share: 2 / 3 },
      { key: "Not recorded", label: "Not recorded", orders: 1, revenue_cents: 600, share: 1 / 3 },
    ])
  })
  it("returns null conversion without visitor data", () => {
    expect(conversion(0, 0)).toBeNull()
    expect(conversion(200, 3)).toBe(1.5)
  })
})

describe("bestSellersLowStock", () => {
  it("keeps best-seller order and each product's scarcest item, ignoring healthy stock", () => {
    const top = [
      { key: "p1", title: "A", units: 9, revenue_cents: 900 },
      { key: "p2", title: "B", units: 5, revenue_cents: 500 },
      { key: "p3", title: "C", units: 1, revenue_cents: 100 },
    ]
    const stock = [
      { product_id: "p2", state: "low", available: 3, unit: "unit" },
      { product_id: "p2", state: "out", available: 0, unit: "unit" },
      { product_id: "p1", state: "ok", available: 30, unit: "unit" },
      { product_id: "p3", state: "no_stock_level", available: 0, unit: "unit" },
    ]
    expect(bestSellersLowStock(top, stock).map((r) => [r.product_id, r.state])).toEqual([["p2", "out"], ["p3", "no_stock_level"]])
  })
})
