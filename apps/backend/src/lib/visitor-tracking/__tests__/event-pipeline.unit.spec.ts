import { readFileSync } from "node:fs"
import { join } from "node:path"
import { clientIpOf } from "../../client-ip"
import { effectiveLocation, parseLocation, recordDeviceLocation } from "../device-location"
import { buildEventRow, ingestBatch, type IngestContext } from "../ingest"
import { resetIpInfoMemory } from "../ip-info"
import { runRetention } from "../retention"
import { ALL_EVENT_TYPES, CLIENT_EVENT_TYPES, cleanParams, parseBatch } from "../validate"

const NOW = new Date("2026-12-03T20:00:00Z")
const vid = "e".repeat(32)

function recordingDb(rowsFor: (sql: string, bindings: readonly unknown[]) => Record<string, unknown>[] = () => []) {
  const calls: { sql: string; bindings: readonly unknown[] }[] = []
  return {
    calls,
    db: {
      raw: async (sql: string, bindings: readonly unknown[] = []) => {
        const s = sql.replace(/\s+/g, " ").trim()
        calls.push({ sql: s, bindings })
        return { rows: rowsFor(s, bindings) }
      },
    },
  }
}

const ctx = (over: Partial<IngestContext> = {}): IngestContext => ({
  now: NOW,
  ip: "8.8.8.8",
  ip_hash: "h".repeat(32),
  ua_hash: "u".repeat(32),
  geo: { country: "US", region: null, city: null },
  device: { device_type: "mobile", browser: "Safari", os: "iOS" },
  verifyOrder: async () => null,
  ...over,
})

describe("event pipeline: event types and parameters", () => {
  it("accepts every client event type and keeps the server-only types out of browser batches", () => {
    for (const type of CLIENT_EVENT_TYPES) {
      const event: Record<string, unknown> = { type, path: "/us/store", product_id: "prod_01", order_id: "order_01" }
      const r = parseBatch({ v: 1, vid, events: [event] })
      expect(r.ok).toBe(true)
    }
    for (const type of ["login", "signup", "device_location", "refund"]) {
      expect(parseBatch({ v: 1, vid, events: [{ type, path: "/" }] }).ok).toBe(false)
    }
  })

  it("keeps only the known, typed parameters of an event type", () => {
    expect(cleanParams("checkout_step", { step: "payment", email: "a@example.com" })).toEqual({ step: "payment" })
    expect(cleanParams("checkout_step", { step: "nonsense" })).toBeNull()
    expect(cleanParams("payment_method", { provider: "pp_cashapp_default" })).toEqual({ provider: "pp_cashapp_default" })
    expect(cleanParams("payment_method", { provider: "visa 4111" })).toBeNull()
    expect(cleanParams("promo_code", { ok: false, code: "FIRE20" })).toEqual({ ok: false })
    expect(cleanParams("scroll_depth", { pct: 50 })).toEqual({ pct: 50 })
    expect(cleanParams("scroll_depth", { pct: 33 })).toBeNull()
    expect(cleanParams("filter_used", { facet: "strain", on: true })).toEqual({ facet: "strain", on: true })
    expect(cleanParams("filter_used", { facet: "my name is jo" })).toBeNull()
    // Search text is never a parameter of any event.
    expect(cleanParams("search", { q: "secret" })).toBeNull()
  })

  it("rejects a parameter object with too many keys", () => {
    const p = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, i]))
    expect(parseBatch({ v: 1, vid, events: [{ type: "checkout_step", path: "/us/checkout", p }] }).ok).toBe(false)
  })

  it("the migration constraint lists exactly the model's event types", () => {
    const text = readFileSync(join(__dirname, "../../../modules/visitor-tracking/migrations/Migration20261203120000.ts"), "utf8")
    const block = text.split("const NEW_TYPES = [")[1].split("]")[0]
    const listed = [...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).sort()
    expect(listed).toEqual([...ALL_EVENT_TYPES].sort())
  })
})

describe("event pipeline: raw IP from the trusted chain only", () => {
  it("takes the proxy's X-Real-IP from a loopback peer", () => {
    expect(clientIpOf({ headers: { "x-real-ip": "8.8.8.8" }, socket: { remoteAddress: "127.0.0.1" } })).toBe("8.8.8.8")
    expect(clientIpOf({ headers: { "x-forwarded-for": "1.2.3.4, 8.8.4.4" }, socket: { remoteAddress: "::1" } })).toBe("8.8.4.4")
  })

  it("refuses a spoofed header from a public peer and uses the socket address instead", () => {
    expect(
      clientIpOf({ headers: { "x-real-ip": "1.1.1.1", "x-forwarded-for": "1.1.1.1", "cf-connecting-ip": "1.1.1.1" }, socket: { remoteAddress: "9.9.9.9" } })
    ).toBe("9.9.9.9")
  })

  it("handles IPv6 and never reports a private address as a shopper", () => {
    expect(clientIpOf({ headers: { "x-real-ip": "2606:4700:4700::1111" }, socket: { remoteAddress: "127.0.0.1" } })).toBe("2606:4700:4700::1111")
    expect(clientIpOf({ headers: { "x-real-ip": "10.0.0.5" }, socket: { remoteAddress: "127.0.0.1" } })).toBeNull()
  })

  it("stores the raw IP on the event and the visitor, and queues it for lookup once", async () => {
    resetIpInfoMemory()
    const batch = parseBatch({ v: 1, vid, events: [{ type: "page_view", path: "/us", eid: "evt-000001" }] })
    if (!batch.ok) throw new Error("bad batch")
    expect(buildEventRow(batch.batch, batch.batch.events[0], ctx()).ip).toBe("8.8.8.8")
    const { db, calls } = recordingDb((s) => (s.includes("returning id") ? [{ id: "x" }] : []))
    await ingestBatch(db, batch.batch, ctx())
    expect(calls.find((c) => c.sql.startsWith("insert into visitor "))!.bindings).toContain("8.8.8.8")
    const queued = calls.filter((c) => c.sql.startsWith("insert into ip_info"))
    expect(queued).toHaveLength(1)
    expect(queued[0].sql).toContain("on conflict (ip_key)")
    expect(buildEventRow(batch.batch, batch.batch.events[0], ctx({ ip: "2606:4700:4700::1111" })).ip_key).toBe("2606:4700:4700:0::/64")
  })
})

describe("event pipeline: device location", () => {
  it("validates and rounds the shared point", () => {
    const loc = parseLocation({ vid, sid: "sess-12345678", lat: 34.0522123456, lon: -118.2436849, accuracy: 18.7, path: "/us?address=1" })!
    expect(loc).toMatchObject({ visitor_id: `vis_${vid}`, latitude: 34.052212, longitude: -118.243685, accuracy_m: 19, path: "/us" })
    expect(parseLocation({ vid, lat: 91, lon: 0, accuracy: 5 })).toBeNull()
    expect(parseLocation({ vid: "nope", lat: 1, lon: 1, accuracy: 5 })).toBeNull()
  })

  it("stores one device_location event, only for an existing visitor", async () => {
    const { db, calls } = recordingDb(() => [{ id: "vev_1" }])
    const loc = parseLocation({ vid, lat: 34.05, lon: -118.24, accuracy: 20 })!
    expect(await recordDeviceLocation(db, loc, { now: NOW, ip: "8.8.8.8" })).toBe(true)
    expect(calls[0].sql).toContain("'device_location'")
    expect(calls[0].sql).toContain("from visitor v where v.id = ?")
  })

  it("a device point overrides the IP location; without either the location is unknown", () => {
    const ip = { latitude: 37.4, longitude: -122.0 }
    expect(effectiveLocation({ latitude: 34.05, longitude: -118.24, accuracy_m: 20 }, ip)).toEqual({ latitude: 34.05, longitude: -118.24, source: "device", accuracy_m: 20 })
    expect(effectiveLocation(null, ip)).toEqual({ latitude: 37.4, longitude: -122.0, source: "ip", accuracy_m: null })
    expect(effectiveLocation(null, null).source).toBeNull()
  })
})

describe("event pipeline: retention", () => {
  it("deletes ipinfo rows that no kept event or visitor refers to, after the events", async () => {
    const order: string[] = []
    const { db } = recordingDb((s) => {
      if (s.startsWith("delete from visitor_event")) order.push("events")
      if (s.startsWith("delete from visitor ")) order.push("visitors")
      if (s.startsWith("delete from ip_info")) {
        order.push("ip_info")
        expect(s).toContain("not exists (select 1 from visitor_event e where e.ip_key = i.ip_key)")
        return [{ id: "ipi_1" }]
      }
      return []
    })
    const result = await runRetention(db, { now: NOW, retentionDays: 395 })
    expect(result.deleted_ip_info).toBe(1)
    expect(order).toEqual(["events", "visitors", "ip_info"])
  })
})
