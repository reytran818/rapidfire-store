import { summarize } from "../../summarize"
import type { OrderFact } from "../../types"
import {
  conversionMetric, dispatchMetric, lostSearchMetric, median, onTimeMetric, outOfStockMetric, percentile,
  replyMetric, salesMetrics, unsubscribeMetric,
} from "../metrics"
import { buildWeeks, weekKeyOf, weekStartOf } from "../weeks"

// 2026-10-17 is a Saturday (Los Angeles); its Monday is 2026-10-12.
const NOW = Date.parse("2026-10-17T18:00:00Z")
const weeks = buildWeeks(NOW, 3)

describe("weeks", () => {
  it("starts on Monday and ends with the current week", () => {
    expect(weeks.map((w) => w.key)).toEqual(["2026-09-28", "2026-10-05", "2026-10-12"])
    expect(weeks[2]).toMatchObject({ from: "2026-10-12", to: "2026-10-18", current: true })
    expect(weeks[0].current).toBe(false)
  })
  it.each([
    ["2026-10-12", "2026-10-12"], // Monday
    ["2026-10-18", "2026-10-12"], // Sunday belongs to the week before the next Monday
    ["2026-10-19", "2026-10-19"],
  ])("weekStartOf %s", (day, monday) => expect(weekStartOf(day)).toBe(monday))
  it("uses Los Angeles time, not UTC, to place an instant", () => {
    // Monday 00:30 UTC is still Sunday evening in Los Angeles.
    expect(weekKeyOf("2026-10-12T00:30:00Z")).toBe("2026-10-05")
    expect(weekKeyOf("2026-10-12T07:30:00Z")).toBe("2026-10-12")
  })
  it("handles the daylight-saving week (Nov 1 2026) with contiguous bounds", () => {
    const w = buildWeeks(Date.parse("2026-11-04T20:00:00Z"), 2)
    expect(w[1].key).toBe("2026-11-02")
    expect(w[0].end.getTime()).toBe(w[1].start.getTime())
    expect(w[0].end.getTime() - w[0].start.getTime()).toBe(169 * 3_600_000) // 25-hour Sunday
  })
  it("clamps the count", () => {
    expect(buildWeeks(NOW, 0)).toHaveLength(8)
    expect(buildWeeks(NOW, 500)).toHaveLength(26)
  })
})

describe("statistics", () => {
  it("median and nearest-rank percentile", () => {
    expect(median([])).toBeNull()
    expect(median([3, 1, 2])).toBe(2)
    expect(median([1, 2, 3, 4])).toBe(2.5)
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9)
    expect(percentile([5], 0.9)).toBe(5)
  })
})

describe("conversion", () => {
  it("divides buyers by visitors and leaves empty weeks null", () => {
    const m = conversionMetric(weeks, [{ week: "2026-10-05", visitors: 200, buyers: 5 }], true)
    expect(m.status).toBe("ok")
    expect(m.points.map((p) => p.value)).toEqual([null, 0.025, null])
  })
  it("says tracking is off when nothing was ever counted and it is switched off", () => {
    expect(conversionMetric(weeks, [], false).status).toBe("tracking_off")
    expect(conversionMetric(weeks, [], true).status).toBe("no_data")
  })
  it("still shows old data when tracking was switched off since", () => {
    expect(conversionMetric(weeks, [{ week: "2026-09-28", visitors: 10, buyers: 1 }], false).status).toBe("ok")
  })
})

const fact = (o: Partial<OrderFact>): OrderFact => ({
  id: "o", number: "1", placed_at: "2026-10-13T20:00:00Z", day: "2026-10-13", status: "pending", paid: true,
  total_cents: 5000, refunded_cents: 0, captured_at: null, refunded_at: null, captures: [], refunds: [], refund_unknown: false,
  refund_state: "none", items_cents: 0, shipping_cents: 0, tax_cents: 0, store_credit_cents: 0, pm_discount_cents: 0, pm_fee_cents: 0,
  method: "card", buyer_key: "c:a", legacy: false, tester: false, first_order: true, promotion_discount_cents: 0, payment_discount_cents: 0, ...o,
})

describe("sales metrics", () => {
  const facts: OrderFact[] = [
    fact({ id: "1", buyer_key: "c:a", first_order: true, total_cents: 4000 }),
    fact({ id: "2", buyer_key: "c:a", first_order: false, total_cents: 6000, day: "2026-10-14" }),
    fact({ id: "3", buyer_key: "c:b", first_order: true, total_cents: 5000, refunded_cents: 1000 }),
    fact({ id: "4", status: "canceled", total_cents: 99999 }),
    fact({ id: "5", paid: false, total_cents: 99999 }),
    fact({ id: "6", tester: true, total_cents: 99999, first_order: false }),
    fact({ id: "7", legacy: true, day: "2026-10-06", placed_at: "2026-10-06T20:00:00Z", total_cents: 3000, first_order: false }),
  ]
  const m = salesMetrics(weeks, facts)
  it("matches the sales report for the same week (revenue, orders, AOV, repeat)", () => {
    for (const w of weeks) {
      const s = summarize(facts, { from: w.from, to: w.to, include_legacy: true, exclude_testers: true })
      const aov = m.aov.points.find((p) => p.week === w.key)!
      const orders = m.orders.points.find((p) => p.week === w.key)!
      const repeat = m.repeat.points.find((p) => p.week === w.key)!
      expect(aov.value).toBe(s.counted.orders ? s.counted.aov_cents : null)
      expect(orders.value).toBe(s.counted.orders || null)
      expect(repeat.value).toBe(s.counted.orders ? s.customers.repeat_orders / s.counted.orders : null)
    }
  })
  it("excludes canceled, unpaid and tester orders; counts imports", () => {
    // current week: orders 1, 2, 3 -> revenue 4000 + 6000 + 4000 = 14000, 3 orders
    expect(m.orders.points[2].value).toBe(3)
    expect(m.aov.points[2].value).toBe(4667)
    expect(m.repeat.points[2].value).toBeCloseTo(1 / 3)
    // previous week: the import
    expect(m.orders.points[1].value).toBe(1)
    expect(m.repeat.points[1].value).toBe(1)
    expect(m.aov.points[0].value).toBeNull()
  })
  it("reports no_data for no orders", () => {
    expect(salesMetrics(weeks, []).aov.status).toBe("no_data")
  })
})

describe("on time", () => {
  const rows = [
    { delivered_at: "2026-10-13T20:00:00Z", window_end: "2026-10-13T21:00:00Z" },
    { delivered_at: "2026-10-13T22:00:01Z", window_end: "2026-10-13T22:00:00Z" },
    { delivered_at: "2026-10-14T22:00:00Z", window_end: "2026-10-14T22:00:00Z" }, // exactly at the end is on time
  ]
  it("counts delivered at or before the window end", () => {
    const m = onTimeMetric(weeks, rows, true)
    expect(m.points[2]).toMatchObject({ numerator: 2, denominator: 3 })
    expect(m.points[1].value).toBeNull()
  })
  it("windows off with no deliveries", () => {
    expect(onTimeMetric(weeks, [], false).status).toBe("windows_off")
    expect(onTimeMetric(weeks, [], true).status).toBe("no_data")
    expect(onTimeMetric(weeks, rows, false).status).toBe("ok")
  })
})

describe("dispatch", () => {
  it("median and p90 hours by week of shipment, skipping negative gaps", () => {
    const base = Date.parse("2026-10-13T00:00:00Z")
    const at = (h: number) => new Date(base + h * 3_600_000).toISOString()
    const rows = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((h) => ({ captured_at: at(0), shipped_at: at(h) }))
    rows.push({ captured_at: at(5), shipped_at: at(1) })
    const m = dispatchMetric(weeks, rows)
    expect(m.points[2]).toMatchObject({ value: 5.5, secondary: 9, denominator: 10 })
    expect(m.points[1].value).toBeNull()
  })
  it("empty is no_data", () => expect(dispatchMetric(weeks, []).status).toBe("no_data"))
})

describe("stock and searches", () => {
  it("uses the last observed night of each week", () => {
    const m = outOfStockMetric(
      weeks,
      [
        { day: "2026-10-13", total: 100, out: 50 },
        { day: "2026-10-16", total: 100, out: 10 },
        { day: "2026-10-06", total: 0, out: 0 },
      ],
      { sizes: 40, out: 4 }
    )
    expect(m.points.map((p) => p.value)).toEqual([null, null, 0.1])
    expect(m.note).toContain("4 of 40")
  })
  it("sums lost searches per week", () => {
    const m = lostSearchMetric(weeks, [{ day: "2026-10-12", count: 3 }, { day: "2026-10-18", count: 4 }, { day: "2026-10-05", count: 1 }])
    expect(m.points.map((p) => p.value)).toEqual([null, 1, 7])
    expect(lostSearchMetric(weeks, []).status).toBe("no_data")
  })
})

describe("reply time", () => {
  it("is not recorded when no note is marked as a customer message", () => {
    const m = replyMetric(weeks, [{ target_id: "o1", kind: "manual", created_at: "2026-10-13T10:00:00Z" }])
    expect(m.status).toBe("not_recorded")
    expect(m.points.every((p) => p.value === null)).toBe(true)
  })
  it("times the first reply after the first unanswered message", () => {
    const m = replyMetric(weeks, [
      { target_id: "o1", kind: "customer_message", created_at: "2026-10-13T10:00:00Z" },
      { target_id: "o1", kind: "customer_message", created_at: "2026-10-13T11:00:00Z" },
      { target_id: "o1", kind: "system", created_at: "2026-10-13T11:30:00Z" },
      { target_id: "o1", kind: "stock_ok", created_at: "2026-10-13T11:45:00Z" }, // the automatic stock-check marker is not a reply
      { target_id: "o1", kind: "manual", created_at: "2026-10-13T14:00:00Z" },
      { target_id: "o2", kind: "customer_message", created_at: "2026-10-14T10:00:00Z" },
      { target_id: "o2", kind: "manual", created_at: "2026-10-14T12:00:00Z" },
      { target_id: "o3", kind: "customer_message", created_at: "2026-10-14T10:00:00Z" }, // unanswered
    ])
    expect(m.status).toBe("ok")
    expect(m.points[2]).toMatchObject({ value: 3, denominator: 2 })
  })
})

describe("unsubscribe rate", () => {
  it("counts unsubscribed and complaint, not bounces, over marketing sends", () => {
    const m = unsubscribeMetric(
      weeks,
      Array(50).fill("2026-10-13T10:00:00Z"),
      [
        { created_at: "2026-10-13T10:00:00Z", reason: "unsubscribed" },
        { created_at: "2026-10-14T10:00:00Z", reason: "complaint" },
        { created_at: "2026-10-14T10:00:00Z", reason: "bounce" },
        { created_at: "2026-10-05T10:00:00Z", reason: "unsubscribed" },
      ]
    )
    expect(m.points[2]).toMatchObject({ value: 0.04, numerator: 2, denominator: 50 })
    expect(m.points[1].value).toBeNull() // no rate without a send, but the count is kept
    expect(m.points[1]).toMatchObject({ numerator: 1, denominator: 0, reason: "no_sends" })
    expect(unsubscribeMetric(weeks, [], []).status).toBe("no_data")
  })
})

import { formatValue, latestTwo, sparkSegments } from "../format"

describe("format", () => {
  it.each([
    ["percent", 0.025, "2.5%"],
    ["percent", 0.5, "50%"],
    ["percent", null, "-"],
    ["cents", 4667, "$46.67"],
    ["hours", 0.5, "30 min"],
    ["hours", 5.55, "5.5 h"],
    ["count", 1234, "1,234"],
  ] as const)("%s %s -> %s", (unit, v, text) => expect(formatValue(unit, v)).toBe(text))
  it("breaks the sparkline at empty weeks", () => {
    const p = (value: number | null) => ({ week: "w", value, secondary: null, numerator: null, denominator: null })
    expect(sparkSegments([p(1), p(null), p(2), p(3)], 90, 10)).toEqual(["0.0,10.0", "60.0,5.0 90.0,0.0"])
    expect(sparkSegments([p(null)], 90, 10)).toEqual([])
    expect(latestTwo([p(1), p(2)]).previous?.value).toBe(1)
  })
})

describe("unsubscribe rate with no sends", () => {
  it("keeps the unsubscribe count when nothing was sent, and is not no_data", () => {
    const m = unsubscribeMetric(weeks, [], [{ created_at: "2026-10-13T10:00:00Z", reason: "unsubscribed" }])
    expect(m.points[2]).toEqual({ week: "2026-10-12", value: null, secondary: null, numerator: 1, denominator: 0, reason: "no_sends" })
    expect(m.status).toBe("ok")
  })
  it("names the welcome email in the definition only when it is counted", () => {
    expect(unsubscribeMetric(weeks, [], [], true).definition).toContain("welcome")
    expect(unsubscribeMetric(weeks, [], [], false).definition).not.toContain("welcome")
  })
})

describe("conversion near the retention limit", () => {
  const rows = [
    { week: "2026-09-28", visitors: 10, buyers: 5 }, // partly purged: must not show a ratio
    { week: "2026-10-05", visitors: 200, buyers: 5 },
  ]
  it("hides weeks that start before the first complete day and says why", () => {
    const m = conversionMetric(weeks, rows, true, "2026-10-01")
    expect(m.points[0]).toMatchObject({ value: null, reason: "not_kept" })
    expect(m.points[1].value).toBe(0.025)
    expect(m.note).toContain("2026-10-01")
  })
  it("a week starting exactly on the first kept day is complete", () => {
    expect(conversionMetric(weeks, rows, true, "2026-09-28").points[0].value).toBe(0.5)
  })
  it("without a limit nothing is hidden", () => {
    expect(conversionMetric(weeks, rows, true).points[0].value).toBe(0.5)
  })
})

describe("load SQL shape", () => {
  const { loadDispatchRows } = jest.requireActual("../load") as typeof import("../load")
  it("dates an order by its FIRST shipment over all fulfilments (filter in having, not in the join)", async () => {
    const seen: string[] = []
    await loadDispatchRows({ raw: async (sql: string) => (seen.push(sql), []), transaction: async (fn: any) => fn() } as any, {
      start: new Date("2026-10-12T07:00:00Z"),
      end: new Date("2026-10-19T07:00:00Z"),
    })
    const sql = seen[0].replace(/\s+/g, " ")
    expect(sql).toMatch(/having min\(f\.shipped_at\) >= \? and min\(f\.shipped_at\) < \?/)
    expect(sql).not.toMatch(/join fulfillment f[^h]*f\.shipped_at >= \?/)
  })
})

describe("buildFlywheel", () => {
  const { buildFlywheel, LAG_NOTE } = jest.requireActual("../build") as typeof import("../build")
  const T = (h: number) => new Date(Date.parse("2026-10-13T00:00:00Z") + h * 3_600_000).toISOString()
  const facts: OrderFact[] = [
    fact({ id: "native", buyer_key: "c:a" }),
    fact({ id: "legacy", buyer_key: "c:b", legacy: true }),
    fact({ id: "tester", buyer_key: "c:c", tester: true }),
    fact({ id: "canceled", buyer_key: "c:d", status: "canceled" }),
    fact({ id: "unpaid", buyer_key: "c:e", paid: false }),
  ]
  function fakeDb(extra: Record<string, any> = {}) {
    const sqls: string[] = []
    const db = {
      transaction: async (fn: any) => fn(db),
      raw: async (sql: string) => {
        sqls.push(sql)
        const has = (t: string) => sql.includes(t)
        if (has("from \"order\" o") && has("min(c.created_at)"))
          return { rows: ["native", "legacy", "tester", "canceled", "unpaid"].map((id) => ({ order_id: id, captured_at: T(0), shipped_at: T(4) })) }
        if (has("from delivery_hold"))
          return { rows: ["native", "legacy", "tester", "canceled", "unpaid"].map((id) => ({ order_id: id, delivered_at: T(5), window_end: T(6) })) }
        if (has("from delivery_setting")) return { rows: [{ enabled: "true" }] }
        if (has("from staff_note")) return { rows: extra.notes ?? [] }
        if (has("from email_lifecycle_setting")) return { rows: [{ welcome_coupon_code: extra.coupon ?? null }] }
        if (has("from notification")) return { rows: extra.sent ?? [] }
        if (has("from email_suppression")) return { rows: extra.sup ?? [] }
        return { rows: [] }
      },
    }
    return { db, sqls }
  }
  const run = (db: any, f: readonly OrderFact[] = facts, over: object = {}) =>
    buildFlywheel({ db, facts: f, now: NOW, weeks: 3, liveStock: null, trackingEnabled: true, retentionDays: 90, ...over })
  const byId = (fw: Awaited<ReturnType<typeof run>>, id: string) => fw.metrics.find((m) => m.id === id)!

  it("dispatch uses native, paid, non-tester, non-canceled orders only", async () => {
    const fw = await run(fakeDb().db)
    expect(byId(fw, "dispatch").points[2]).toMatchObject({ value: 4, denominator: 1 })
  })
  it("on-time keeps imported paid orders but drops testers, canceled and unpaid", async () => {
    const fw = await run(fakeDb().db)
    expect(byId(fw, "on_time").points[2]).toMatchObject({ numerator: 2, denominator: 2 })
  })
  it("reply rows drop tester orders", async () => {
    const notes = [
      { target_id: "tester", kind: "customer_message", created_at: T(1) },
      { target_id: "tester", kind: "manual", created_at: T(2) },
      { target_id: "native", kind: "customer_message", created_at: T(1) },
      { target_id: "native", kind: "manual", created_at: T(3) },
    ]
    const fw = await run(fakeDb({ notes }).db)
    expect(byId(fw, "reply_time").points[2]).toMatchObject({ value: 2, denominator: 1 })
  })
  it("a store with no orders and no visitors gives empty weeks, not zeros", async () => {
    const fw = await run(fakeDb().db, [], { trackingEnabled: false })
    expect(fw.metrics).toHaveLength(10)
    expect(byId(fw, "conversion").status).toBe("tracking_off")
    expect(byId(fw, "paid_orders").points.every((p) => p.value === null)).toBe(true)
    expect(byId(fw, "aov").status).toBe("no_data")
  })
  it("counts the welcome email as a marketing send only while a code is set", async () => {
    const withCode = fakeDb({ coupon: "WELCOME" })
    await run(withCode.db)
    const sentQuery = (sqls: string[]) => sqls.find((q) => q.includes("from notification"))!
    expect(sentQuery(withCode.sqls)).toContain("template = any")
    const calls: unknown[][] = []
    const spy = { ...withCode.db, raw: async (sql: string, b?: unknown[]) => (calls.push([sql, b]), withCode.db.raw(sql)) }
    await run(spy)
    expect(String(calls.find((c) => String(c[0]).includes("from notification"))![1])).toContain("welcome")
    calls.length = 0
    const noCode = fakeDb()
    await run({ ...noCode.db, raw: async (sql: string, b?: unknown[]) => (calls.push([sql, b]), noCode.db.raw(sql)) })
    expect(String(calls.find((c) => String(c[0]).includes("from notification"))![1])).not.toContain("welcome")
  })
  it("marks weeks older than the retention window as not kept and carries the lag note", async () => {
    const fw = await run(fakeDb().db, facts, { retentionDays: 7 })
    expect(byId(fw, "conversion").points[0].reason).toBe("not_kept")
    expect(fw.lag_note).toBe(LAG_NOTE)
    expect(fw.as_of).toBe(new Date(NOW).toISOString())
  })
  it("retention boundary: the Monday exactly `retention` days back lost its first day, one day later is complete", async () => {
    const { addDays, laDay } = jest.requireActual("../../../visitor-tracking/days") as typeof import("../../../visitor-tracking/days")
    const { planRetention } = jest.requireActual("../../../visitor-tracking/retention") as typeof import("../../../visitor-tracking/retention")
    const today = laDay(new Date(NOW))
    const monday = buildWeeks(NOW, 3)[1].from
    const gap = (() => { let n = 0; while (addDays(monday, n) < today) n++; return n })()
    // retention = gap: oldest kept day is monday + 1, so that Monday was purged.
    const purged = await run(fakeDb().db, facts, { retentionDays: gap })
    expect(byId(purged, "conversion").points[1].reason).toBe("not_kept")
    // retention = gap + 1: oldest kept day is the Monday itself.
    const kept = await run(fakeDb().db, facts, { retentionDays: gap + 1 })
    expect(byId(kept, "conversion").points[1].reason).not.toBe("not_kept")
    // agrees with what the retention job really deletes
    const plan = planRetention({ now: new Date(NOW), retentionDays: gap + 1, eventDays: [] })
    expect(plan.delete_before.getTime()).toBeLessThanOrEqual(new Date(`${monday}T12:00:00Z`).getTime())
  })
  it("states the welcome-count limit in the definition", () => {
    expect(unsubscribeMetric(weeks, [], [], true).definition).toContain("known limit")
  })
})

describe("the unsubscribe list is a current list, not a log", () => {
  it("says a closed week can fall after the fact, and why", () => {
    const d = unsubscribeMetric(weeks, [], []).definition
    expect(d).toContain("current list")
    expect(d).toContain("can fall after the fact")
    expect(d).toContain("confirms marketing again")
  })
})

describe("closed weeks can be restated", () => {
  const { buildFlywheel, RESTATED_NOTE } = jest.requireActual("../build") as typeof import("../build")
  const { readFileSync } = jest.requireActual("node:fs") as typeof import("node:fs")
  const { join } = jest.requireActual("node:path") as typeof import("node:path")
  const emptyDb: any = { transaction: async (fn: any) => fn(emptyDb), raw: async () => ({ rows: [] }) }

  it("carries a note naming every source that can change after its week closes", async () => {
    const fw = await buildFlywheel({ db: emptyDb, facts: [], now: NOW, weeks: 3, liveStock: null, trackingEnabled: true, retentionDays: 90 })
    expect(fw.restated_note).toBe(RESTATED_NOTE)
    for (const word of ["canceled", "refunded", "returned", "unsubscribe", "complaint", "erased"]) expect(RESTATED_NOTE).toContain(word)
  })

  it("says plainly that a closed week can still change", () => {
    expect(RESTATED_NOTE).toContain("Closed weeks can still change.")
  })

  it("says an erasure also removes order notes, which feed the reply-time row", () => {
    expect(RESTATED_NOTE).toContain("order notes")
  })

  it("says an erasure clears the imported-payment record of the orders, which feeds the sales rows", () => {
    expect(RESTATED_NOTE).toContain("imported-payment record")
    expect(RESTATED_NOTE).toContain("imported paid orders can leave the sales rows")
    expect(RESTATED_NOTE).toContain("imported/new split")
  })

  it("names the imported-payment record for every row built from the order facts", () => {
    const { RESTATED_COVERAGE } = jest.requireActual("../build") as typeof import("../build")
    for (const id of ["aov", "paid_orders", "repeat_rate", "dispatch", "on_time"]) expect(RESTATED_COVERAGE[id]).toContain("imported-payment record")
  })

  it("the order facts query reads the order metadata, so the note must name its erasure", () => {
    const { FACTS_SQL } = jest.requireActual("../../facts") as typeof import("../../facts")
    expect(FACTS_SQL).toContain("o.metadata")
    expect(RESTATED_NOTE).toContain("imported-payment record")
  })

  it("covers the source of every metric the page shows", async () => {
    const { RESTATED_COVERAGE } = jest.requireActual("../build") as typeof import("../build")
    const fw = await buildFlywheel({ db: emptyDb, facts: [], now: NOW, weeks: 3, liveStock: null, trackingEnabled: true, retentionDays: 90 })
    for (const m of fw.metrics) {
      expect(Object.keys(RESTATED_COVERAGE)).toContain(m.id)
      for (const word of RESTATED_COVERAGE[m.id]) expect(RESTATED_NOTE).toContain(word)
    }
    for (const id of Object.keys(RESTATED_COVERAGE)) expect(fw.metrics.map((m) => m.id)).toContain(id)
  })

  it("the admin page shows the note", () => {
    const page = join(__dirname, "..", "..", "..", "..", "admin", "routes", "flywheel", "page.tsx")
    expect(readFileSync(page, "utf8")).toContain("restated_note")
  })
})

describe("flywheel queries bind every placeholder", () => {
  const { buildFlywheel } = jest.requireActual("../build") as typeof import("../build")

  it("passes exactly one binding per ? in each query the page runs", async () => {
    const calls: Array<{ sql: string; bindings: unknown[] }> = []
    const db: any = {
      transaction: async (fn: any) => fn(db),
      raw: async (sql: string, bindings: unknown[] = []) => (calls.push({ sql, bindings }), { rows: [] }),
    }
    await buildFlywheel({ db, facts: [], now: NOW, weeks: 3, liveStock: null, trackingEnabled: true, retentionDays: 90 })
    expect(calls).toHaveLength(10)
    for (const c of calls) expect((c.sql.match(/\?/g) ?? []).length).toBe(c.bindings.length)
  })
})
