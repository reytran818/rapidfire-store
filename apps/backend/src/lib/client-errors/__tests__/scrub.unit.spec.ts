import { normaliseReport, reportFingerprint, scrubPage, scrubText } from "../scrub"

describe("client error scrubbing", () => {
  it("strips query strings, fragments and hosts from addresses", () => {
    expect(scrubPage("https://shop.example/us/products/blue-dream?email=a@b.com&token=abc#frag")).toBe("/us/products/blue-dream")
    expect(scrubPage("/us/order/order_01HZZZZZZZZZZZZZZZZZZZZ/confirmed")).toBe("/us/order/:id/confirmed")
    expect(scrubPage(undefined)).toBe("/")
  })
  it("removes emails, tokens, long numbers and opaque strings from messages", () => {
    const out = scrubText("Failed for a@b.com with eyJhbGciOi.eyJzdWIiOiIx.abcDEF1234 order 123456789 key abcdefghijklmnopqrstuvwxyz0123456789", 300)
    expect(out).not.toMatch(/a@b\.com/)
    expect(out).not.toMatch(/eyJ/)
    expect(out).not.toMatch(/123456789/)
    expect(out).not.toMatch(/abcdefghijklmnopqrstuvwxyz/)
  })
  it("redacts authorization-like values", () => {
    expect(scrubText("Authorization: Bearer sk_live_whatever", 100)).toContain("[redacted]")
    expect(scrubText("password=hunter2", 100)).not.toContain("hunter2")
  })
  it("caps lengths and drops unknown fields", () => {
    const r = normaliseReport({ message: "word ".repeat(300), stack: "line ".repeat(1000), page: "/us", email: "a@b.com", cookie: "c" })
    expect(r!.message.length).toBeLessThanOrEqual(300)
    expect(r!.message.length).toBeGreaterThan(290)
    expect(r!.stack!.length).toBeLessThanOrEqual(1500)
    expect(Object.keys(r!).sort()).toEqual(["column", "kind", "line", "message", "page", "release", "source", "stack"])
  })
  it("returns null for unusable payloads and normalises kind and release", () => {
    expect(normaliseReport(null)).toBeNull()
    expect(normaliseReport({ message: "" })).toBeNull()
    expect(normaliseReport({ message: "boom", kind: "weird", release: "bad release!" })).toMatchObject({ kind: "error", release: null })
    expect(normaliseReport({ message: "boom", kind: "render", release: "abc-1.2" })).toMatchObject({ kind: "render", release: "abc-1.2" })
  })
  it("fingerprints the same bug the same way", () => {
    const a = normaliseReport({ message: "boom", source: "/_next/static/a.js", line: 3 })!
    const b = normaliseReport({ message: "boom", source: "/_next/static/a.js", line: 3, page: "/us/other" })!
    expect(reportFingerprint(a)).toBe(reportFingerprint(b))
  })
})
