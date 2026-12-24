import { buildEventRow, ingestBatch, isTouch, type IngestContext } from "../ingest"
import { parseBatch } from "../validate"
import { hashIp, hashUserAgent } from "../hash"

const NOW = new Date("2026-10-11T20:00:00Z")
// Columns per inserted event row (ingest.ts EVENT_COLUMNS).
const EVENT_WIDTH = 29
const vid = "d".repeat(32)
const SECRET = "test-secret-0123456789"

const ctx = (over: Partial<IngestContext> = {}): IngestContext => ({
  now: NOW,
  ip_hash: hashIp(SECRET, "203.0.113.9"),
  ua_hash: hashUserAgent(SECRET, "Mozilla/5.0 Chrome/124"),
  geo: { country: "US", region: "California", city: "Los Angeles" },
  device: { device_type: "mobile", browser: "Safari", os: "iOS" },
  verifyOrder: async (id) => (id === "order_real" ? { value: 61.5, currency_code: "USD" } : null),
  ...over,
})

function batchOf(events: unknown[], extra: Record<string, unknown> = {}) {
  const r = parseBatch({ v: 1, vid, sid: "session-abcdef", events, ...extra })
  if (!r.ok) throw new Error(r.reason)
  return r.batch
}

function recordingDb() {
  const calls: { sql: string; bindings: readonly unknown[] }[] = []
  return {
    calls,
    db: {
      raw: async (sql: string, bindings: readonly unknown[] = []) => {
        calls.push({ sql: sql.replace(/\s+/g, " ").trim(), bindings })
        return { rows: sql.includes("returning id") ? bindings.filter((_, i) => i % EVENT_WIDTH === 0).map((id) => ({ id })) : [] }
      },
    },
  }
}

describe("visitor tracking: ingestion", () => {
  it("stores keyed hashes, never the raw address or user agent", () => {
    const batch = batchOf([{ type: "page_view", path: "/us", landing: true }])
    const row = buildEventRow(batch, batch.events[0], ctx())
    const text = JSON.stringify(row)
    expect(text).not.toContain("203.0.113.9")
    expect(text).not.toContain("Mozilla")
    expect(row.ip_hash).toMatch(/^[a-f0-9]{32}$/)
    expect(row.ua_hash).toMatch(/^[a-f0-9]{32}$/)
    expect(row.country).toBe("US")
  })

  it("dates an event by its age in the batch", () => {
    const batch = batchOf([{ type: "page_view", path: "/us", t: 5000 }])
    expect((buildEventRow(batch, batch.events[0], ctx()).occurred_at as Date).getTime()).toBe(NOW.getTime() - 5000)
  })

  it("puts attribution only on the landing event", () => {
    const batch = batchOf(
      [
        { type: "page_view", path: "/us", landing: true },
        { type: "page_view", path: "/us/store" },
      ],
      { attr: { utm_source: "ig", utm_campaign: "fall" } }
    )
    const [a, b] = batch.events.map((e) => buildEventRow(batch, e, ctx()))
    expect(a).toMatchObject({ utm_source: "ig", utm_campaign: "fall", landing: true })
    expect(b).toMatchObject({ utm_source: null, utm_campaign: null, landing: false })
  })

  it("treats a campaign or an outside referrer as a touch, a plain landing as not", () => {
    expect(isTouch(null)).toBe(false)
    expect(isTouch({ utm_source: null, utm_medium: null, utm_campaign: null, utm_term: "x", utm_content: null, referrer_host: null, landing_path: "/" })).toBe(false)
    expect(isTouch({ utm_source: "ig", utm_medium: null, utm_campaign: null, utm_term: null, utm_content: null, referrer_host: null, landing_path: "/" })).toBe(true)
    expect(isTouch({ utm_source: null, utm_medium: null, utm_campaign: null, utm_term: null, utm_content: null, referrer_host: "google.com", landing_path: "/" })).toBe(true)
  })

  it("records a purchase only for a real recent order and takes the value from the order", async () => {
    const { db, calls } = recordingDb()
    const batch = batchOf([
      { type: "purchase", path: "/us/order/x/confirmed", order_id: "order_real" },
      { type: "purchase", path: "/us/order/x/confirmed", order_id: "order_fake" },
    ])
    const result = await ingestBatch(db, batch, ctx())
    expect(result.dropped).toBe(1)
    const purchaseInserts = calls.filter((c) => c.sql.includes("on conflict (order_id)"))
    expect(purchaseInserts).toHaveLength(1)
    expect(purchaseInserts[0].bindings).toContain(61.5)
    expect(purchaseInserts[0].bindings).toContain("USD")
    expect(purchaseInserts[0].bindings).toContain("order_real")
    expect(purchaseInserts.some((c) => c.bindings.includes("order_fake"))).toBe(false)
  })

  it("a purchase claimed with an order lookup that throws is dropped, not stored", async () => {
    const { db, calls } = recordingDb()
    const batch = batchOf([{ type: "purchase", path: "/us/order/x/confirmed", order_id: "order_real" }])
    const result = await ingestBatch(db, batch, ctx({ verifyOrder: async () => Promise.reject(new Error("db")) }))
    expect(result.dropped).toBe(1)
    expect(calls.some((c) => c.sql.includes("on conflict (order_id)"))).toBe(false)
  })

  it("makes a retried beacon harmless (duplicate event keys are ignored by the database)", async () => {
    const { db, calls } = recordingDb()
    await ingestBatch(db, batchOf([{ type: "page_view", path: "/us", eid: "evt-123456" }]), ctx())
    const insert = calls.find((c) => c.sql.startsWith("insert into visitor_event"))
    expect(insert?.sql).toContain("on conflict (visitor_id, event_key) where deleted_at is null do nothing")
  })

  it("upserts the visitor with first and last touch and a session count from landings", async () => {
    const { db, calls } = recordingDb()
    await ingestBatch(
      db,
      batchOf([{ type: "page_view", path: "/us", landing: true }], { attr: { utm_source: "ig", landing: "/us" } }),
      ctx()
    )
    const upsert = calls.find((c) => c.sql.startsWith("insert into visitor "))!
    expect(upsert.sql).toContain("on conflict (id) do update")
    expect(upsert.bindings[0]).toBe(`vis_${vid}`)
    expect(calls.some((c) => c.sql.startsWith("update visitor set last_utm_source"))).toBe(true)
  })
})
