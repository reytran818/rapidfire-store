import type { TrackEvent } from "../types"
import { eventKeyFor, toWire } from "../wire"

const EVENT_KEY = /^[A-Za-z0-9_-]{6,40}$/
const random = () => "abcdef0123456789"

describe("first-party rows", () => {
  it("a purchase key is stable per order, so a reload never makes a second purchase", () => {
    const e: TrackEvent = { type: "purchase", orderId: "order_01KABCDEF", items: [], value: 1, currency: "usd" }
    expect(eventKeyFor(e, random)).toBe("p-order_01KABCDEF")
    expect(eventKeyFor(e, () => "other")).toBe(eventKeyFor(e, random))
    expect(EVENT_KEY.test(eventKeyFor({ ...e, orderId: "order_" + "x".repeat(60) }, random))).toBe(true)
  })

  it("one row per item, the first with the shared key, the rest suffixed", () => {
    const rows = toWire({ type: "add_to_cart", items: [{ productId: "p1", quantity: 2 }, { variantId: "v2" }] }, "/us/store", "abcdef0123456789")
    expect(rows).toEqual([
      { type: "add_to_cart", path: "/us/store", eid: "abcdef0123456789", product_id: "p1", quantity: 2 },
      { type: "add_to_cart", path: "/us/store", eid: "abcdef0123456789-1", variant_id: "v2", quantity: 1 },
    ])
    for (const r of rows) expect(EVENT_KEY.test(r.eid)).toBe(true)
  })

  it("keeps only typed parameters and never free text", () => {
    expect(toWire({ type: "promo_code", ok: false }, "/us/checkout", "k".repeat(16))[0].p).toEqual({ ok: false })
    expect(toWire({ type: "checkout_step", step: "payment" }, "/", "k".repeat(16))[0].p).toEqual({ step: "payment" })
    expect(toWire({ type: "search", results: 0 }, "/", "k".repeat(16))[0]).toMatchObject({ results: 0 })
    expect(toWire({ type: "page_view", path: "/us" }, "/us", "k".repeat(16), true)[0].landing).toBe(true)
  })

  it("sign_up and login are written by the server, never by the browser", () => {
    expect(toWire({ type: "sign_up" }, "/", "k".repeat(16))).toEqual([])
    expect(toWire({ type: "login" }, "/", "k".repeat(16))).toEqual([])
  })
})
