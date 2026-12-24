import { buildFunnel, depthCountsFromDepths, depthOfEventType } from "../funnel"
import { mergeDaily, parseDays } from "../dashboard"

describe("visitor tracking: funnel maths", () => {
  it("counts everyone who reached a stage or went past it", () => {
    // 100 visitors: 40 stopped at visit, 30 at product view, 20 at cart, 6 at checkout, 4 bought.
    const f = buildFunnel([40, 30, 20, 6, 4])
    expect(f.map((r) => r.visitors)).toEqual([100, 60, 30, 10, 4])
    expect(f.map((r) => r.stage)).toEqual(["visit", "product_view", "add_to_cart", "begin_checkout", "purchase"])
  })

  it("computes step and overall conversion rates", () => {
    const f = buildFunnel([40, 30, 20, 6, 4])
    expect(f[0]).toMatchObject({ step_rate: null, overall_rate: 1 })
    expect(f[1]).toMatchObject({ step_rate: 0.6, overall_rate: 0.6 })
    expect(f[2]).toMatchObject({ step_rate: 0.5, overall_rate: 0.3 })
    expect(f[3]).toMatchObject({ step_rate: 0.3333, overall_rate: 0.1 })
    expect(f[4]).toMatchObject({ step_rate: 0.4, overall_rate: 0.04 })
  })

  it("is non-increasing and handles an empty funnel without dividing by zero", () => {
    const f = buildFunnel([])
    expect(f.every((r) => r.visitors === 0)).toBe(true)
    expect(f.every((r) => r.step_rate === null && r.overall_rate === null)).toBe(true)
    const g = buildFunnel([0, 0, 3, 0, 0])
    expect(g.map((r) => r.visitors)).toEqual([3, 3, 3, 0, 0])
    expect(g[3].step_rate).toBe(0)
  })

  it("a shopper who adds from a tile (no product view) still counts as having reached the product-view stage", () => {
    const depths = [depthOfEventType("page_view"), depthOfEventType("add_to_cart")]
    const f = buildFunnel(depthCountsFromDepths([Math.max(...depths)]))
    expect(f.map((r) => r.visitors)).toEqual([1, 1, 1, 0, 0])
  })

  it("maps event types to depths", () => {
    expect(["page_view", "search", "login", "product_view", "add_to_cart", "begin_checkout", "purchase", "weird"].map(depthOfEventType)).toEqual([0, 0, 0, 1, 2, 3, 4, 0])
  })
})

describe("visitor tracking: dashboard helpers", () => {
  it("clamps the range", () => {
    expect(parseDays(undefined)).toBe(30)
    expect(parseDays("7")).toBe(7)
    expect(parseDays("0")).toBe(30)
    expect(parseDays("99999")).toBe(365)
    expect(parseDays("abc")).toBe(30)
  })

  it("uses live rows, then the archive, then zeros for each day", () => {
    const row = (day: string, visitors: number) => ({ day, visitors, sessions: visitors, new_visitors: 0, returning_visitors: visitors, page_views: 0, purchases: 0, revenue: 0 })
    const merged = mergeDaily(["2026-01-01", "2026-01-02", "2026-01-03"], [row("2026-01-03", 5)], [row("2026-01-02", 9), row("2026-01-03", 99)])
    expect(merged.map((d) => [d.day, d.visitors, d.source])).toEqual([
      ["2026-01-01", 0, "none"],
      ["2026-01-02", 9, "archive"],
      ["2026-01-03", 5, "events"],
    ])
  })
})
