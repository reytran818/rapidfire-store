import { cleanLabel, cleanPath, MAX_EVENTS_PER_BATCH, parseBatch, referrerHost } from "../validate"

const vid = "a".repeat(32)
const base = (events: unknown[], extra: Record<string, unknown> = {}) => ({ v: 1, vid, sid: "sess-12345678", events, ...extra })

describe("visitor tracking: batch validation", () => {
  it("accepts a normal batch and prefixes the visitor id", () => {
    const r = parseBatch(base([{ type: "page_view", path: "/us/store", landing: true }]))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.batch.visitor_id).toBe(`vis_${vid}`)
      expect(r.batch.events[0]).toMatchObject({ type: "page_view", path: "/us/store", landing: true })
    }
  })

  it("rejects a malformed visitor id, a wrong version and an empty batch", () => {
    expect(parseBatch({ ...base([{ type: "page_view", path: "/" }]), vid: "nope" }).ok).toBe(false)
    expect(parseBatch({ ...base([{ type: "page_view", path: "/" }]), v: 2 }).ok).toBe(false)
    expect(parseBatch(base([])).ok).toBe(false)
    expect(parseBatch(null).ok).toBe(false)
    expect(parseBatch("x").ok).toBe(false)
  })

  it("caps the number of events per batch", () => {
    const many = Array.from({ length: MAX_EVENTS_PER_BATCH + 1 }, () => ({ type: "page_view", path: "/" }))
    expect(parseBatch(base(many)).ok).toBe(false)
    expect(parseBatch(base(many.slice(0, MAX_EVENTS_PER_BATCH))).ok).toBe(true)
  })

  it("does not let a browser send login, signup or unknown event types", () => {
    for (const type of ["login", "signup", "identify", "custom", "admin"]) {
      expect(parseBatch(base([{ type, path: "/" }])).ok).toBe(false)
    }
  })

  it("strips the query string and fragment from paths", () => {
    expect(cleanPath("/us/account/reset-password?token=abc&email=a@b.co#x")).toBe("/us/account/reset-password")
    expect(cleanPath("https://evil.example/x")).toBeNull()
    expect(cleanPath("//evil.example")).toBeNull()
    expect(cleanPath("no-slash")).toBeNull()
  })

  it("redacts an address-like path segment", () => {
    expect(cleanPath("/us/jo@example.com/orders")).toBe("/us/[redacted]/orders")
    expect(cleanPath("/us/jo%40example.com")).toBe("/us/[redacted]")
  })

  it("replaces an order id in a path with a placeholder", () => {
    expect(cleanPath("/us/order/order_01M4MG4VQ02F142YYB0R8G63AY/confirmed")).toBe("/us/order/:order/confirmed")
    expect(cleanPath("/us/products/order-bag")).toBe("/us/products/order-bag")
  })

  it("replaces transfer tokens and other long opaque segments", () => {
    expect(cleanPath("/us/order/order_01ABC/transfer/Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA/accept")).toBe("/us/order/:order/transfer/:token/:token")
    expect(cleanPath("/us/something/Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA")).toBe("/us/something/:token")
    expect(cleanPath("/us/x/0123456789abcdef0123456789abcdef")).toBe("/us/x/:token")
    expect(cleanPath("/us/products/cannabiotix-98-octane-35g-extra-long-handle")).toBe("/us/products/cannabiotix-98-octane-35g-extra-long-handle")
  })

  it("keeps only the ids an event type needs and drops events without them", () => {
    const r = parseBatch(
      base([
        { type: "product_view", path: "/us/products/x", product_id: "prod_01ABC", variant_id: "variant_x", order_id: "order_1" },
        { type: "product_view", path: "/us/products/y" },
        { type: "add_to_cart", path: "/us/store", variant_id: "variant_01", quantity: 2 },
        { type: "add_to_cart", path: "/us/store" },
        { type: "purchase", path: "/us/order/o/confirmed", order_id: "order_01XYZ" },
        { type: "purchase", path: "/us/order/o/confirmed" },
      ])
    )
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.batch.events.map((e) => e.type)).toEqual(["product_view", "add_to_cart", "purchase"])
      expect(r.batch.events[0]).toMatchObject({ product_id: "prod_01ABC", variant_id: null, order_id: null })
      expect(r.batch.events[1]).toMatchObject({ variant_id: "variant_01", quantity: 2 })
    }
  })

  it("never stores search text, only a result bucket", () => {
    const r = parseBatch(base([{ type: "search", path: "/us/search", results: 3, q: "jo@example.com" }]))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.batch.events[0].detail).toBe("1-5")
      expect(JSON.stringify(r.batch)).not.toContain("example.com")
    }
  })

  it("rejects ids with odd characters and over-long fields", () => {
    const bad = parseBatch(base([{ type: "product_view", path: "/", product_id: "prod 1; drop table" }]))
    expect(bad.ok).toBe(false)
    expect(parseBatch(base([{ type: "page_view", path: "/" + "a".repeat(500) }])).ok).toBe(false)
  })

  it("clamps the event age and ignores a bad session id", () => {
    const r = parseBatch({ ...base([{ type: "page_view", path: "/", t: 3_600_000 }]), sid: "bad sid!" })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.batch.events[0].offset_ms).toBe(600_000)
      expect(r.batch.session_id).toBeNull()
    }
  })

  it("cleans attribution: lower-case labels, referrer host only", () => {
    expect(cleanLabel("  Summer SALE <script>  ")).toBe("summer sale script")
    expect(referrerHost("https://www.Google.com/search?q=secret&x=1")).toBe("google.com")
    expect(referrerHost("javascript:alert(1)")).toBeNull()
    const r = parseBatch(
      base([{ type: "page_view", path: "/", landing: true }], {
        attr: { utm_source: "IG", utm_campaign: "fall", referrer: "https://l.instagram.com/?u=https%3A%2F%2Fprivate", landing: "/us?utm_source=IG" },
      })
    )
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.batch.attribution).toMatchObject({ utm_source: "ig", utm_campaign: "fall", referrer_host: "l.instagram.com", landing_path: "/us" })
    }
  })

  it("only a page view can be a landing", () => {
    const r = parseBatch(base([{ type: "product_view", path: "/", product_id: "prod_1", landing: true }]))
    expect(r.ok && r.batch.events[0].landing).toBe(false)
  })
})
