import { parseAnalyticsQuery } from "../range"
import { funnelRows, percentChange, summarizeMoney } from "../metrics"
import { binPoints, zipPoint } from "../heatmap"
import { csvCell } from "../csv"
import { analyticsRoleAllowed } from "../access"
import { ROLES } from "../../../staff/roles"

const now = new Date("2026-12-04T20:00:00Z")

describe("analytics range and filters", () => {
  it("compares equal Los Angeles calendar periods across DST", () => {
    const q = parseAnalyticsQuery({ from: "2026-03-08", to: "2026-03-08", compare: "previous" }, now)
    expect(q.current.start.toISOString()).toBe("2026-03-08T08:00:00.000Z")
    expect(q.current.end.toISOString()).toBe("2026-03-09T07:00:00.000Z")
    expect(q.previous?.from).toBe("2026-03-07")
  })
  it.each([
    { from: "2026-02-30" },
    { from: "2025-01-01", to: "2026-12-01" },
    { from: "2026-12-04", to: "2026-12-03" },
    { event: "DROP TABLE" },
    { event: "purchase", param: "email", value: "test@example.com" },
    { event: "scroll_depth", param: "pct", value: "99" },
    { compare: "custom", compare_from: "2026-01-01" },
    { view: "raw" },
    { device: "fake" },
  ])("refuses malformed or unbounded queries %j", (query) => {
    expect(() => parseAnalyticsQuery(query, now)).toThrow()
  })
  it("accepts only typed event parameters and maps the view_item name", () => {
    expect(parseAnalyticsQuery({ event: "view_item" }, now).event).toBe("product_view")
    expect(parseAnalyticsQuery({ event: "scroll_depth", param: "pct", value: "50" }, now).params).toEqual({ pct: 50 })
    expect(parseAnalyticsQuery({ event: "promo_code", param: "ok", value: "false" }, now).params).toEqual({ ok: false })
  })
  it.each(["123", "false"])("preserves string parameter %s instead of guessing its type", (value) => {
    expect(parseAnalyticsQuery({ event: "view_item_list", param: "list", value }, now).params).toEqual({ list: value })
  })
})

describe("analytics maths", () => {
  it("keeps empty rates unknown and calculates drop-off without inventing stages", () => {
    expect(funnelRows([10, 8, 4, 3, 3, 1]).map((r) => r.drop_off)).toEqual([null, 2, 4, 1, 0, 2])
    expect(funnelRows([0, 0, 0, 0, 0, 0])[1].step_rate).toBeNull()
    expect(funnelRows([10, 8, 4, 3, 3, 1])[5].overall_rate).toBe(10)
    expect(percentChange(5, 0)).toBeNull()
    expect(percentChange(0, 5)).toBe(-100)
  })
  it("never mixes currencies and sums decimal order values in cents", () => {
    expect(
      summarizeMoney([
        { currency: "USD", cents: "301", orders: "2" },
        { currency: "EUR", cents: "500", orders: "1" },
      ])
    ).toEqual([
      { currency: "USD", revenue: 3.01, orders: 2, aov: 1.51 },
      { currency: "EUR", revenue: 5, orders: 1, aov: 5 },
    ])
  })
})

describe("offline maps and the privacy floor", () => {
  it("counts distinct subjects, drops invalid coordinates, and never returns a small bin", () => {
    const points = ["a", "b", "c"].map((id) => ({ id, lat: 34.052, lon: -118.244, source: "device" as const }))
    expect(binPoints([...points, points[0], { id: "x", lat: 40, lon: -70, source: "ip" }])).toEqual([
      { x: -1183, y: 340, count: 3, value: 3 },
    ])
    expect(binPoints([{ id: "x", lat: NaN, lon: 0, source: "device" }])).toEqual([])
  })
  it("uses a fixed grid, including negative longitude, independent of viewport", () => {
    const pts = ["a", "b", "c"].map((id) => ({ id, lat: 0.01, lon: -0.01, source: "ip" as const }))
    expect(binPoints(pts)[0]).toMatchObject({ x: -1, y: 0, count: 3 })
  })
  it("geocodes ZIP+4 offline, preserves leading zeroes, and refuses unknown or foreign ZIPs", () => {
    expect(zipPoint("90012-1234", "us")).toEqual(zipPoint("90012", "US"))
    expect(zipPoint("02108", "us")).not.toBeNull()
    expect(zipPoint("99999", "us")).toBeNull()
    expect(zipPoint("90012", "ca")).toBeNull()
    expect(zipPoint("90012 anything", "us")).toBeNull()
    expect(zipPoint("90012", "us")?.lat).toBeGreaterThan(33)
  })
})

it("exports quoted, formula-safe CSV cells", () => {
  expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"')
  expect(csvCell("\t+SUM(1,2)")).toBe('"\' +SUM(1,2)"')
  expect(csvCell("plain, text")).toBe('"plain, text"')
})

it("requires an explicitly assigned owner or manager, even for legacy or unrestricted unassigned accounts", () => {
  for (const role of [...ROLES, "legacy_full", null, "unknown"]) {
    expect(analyticsRoleAllowed(role)).toBe(role === "owner" || role === "manager")
  }
})
