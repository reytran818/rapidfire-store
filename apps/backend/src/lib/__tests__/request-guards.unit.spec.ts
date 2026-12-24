import { MemoryRateLimitStore } from "../rate-limit/memory-store"
import { getRateLimitStore } from "../rate-limit/store"

// These unit assertions advance a supplied clock; Redis uses its own server clock.
jest.mock("../rate-limit/store", () => ({
  ...jest.requireActual("../rate-limit/store"),
  getRateLimitStore: jest.fn(() => new (jest.requireActual("../rate-limit/memory-store").MemoryRateLimitStore)()),
}))
beforeEach(() => jest.mocked(getRateLimitStore).mockReturnValue(new MemoryRateLimitStore()))

import { checkoutIpDigestFor, clientIpOf, ipDigest, isPublicIp, recordCheckoutClientIp, rememberCheckoutIp } from "../client-ip"
import { AwaitingByIp, mayOpenAwaiting } from "../crypto-awaiting-cap"
import { FixedWindowLimiter, rateLimit } from "../rate-limit"
import { allowStrainProfile, PUBLIC_STRAIN_PROFILE_FIELDS, rewriteStrainProfileFields } from "../strain-profile-fields"

// Invented addresses (documentation ranges) only.

describe("client IP (last hop, public only)", () => {
  it("prefers X-Real-IP, then the LAST X-Forwarded-For entry, then the socket", () => {
    expect(clientIpOf({ headers: { "x-real-ip": "203.0.113.5", "x-forwarded-for": "198.51.100.1" } })).toBe("203.0.113.5")
    expect(clientIpOf({ headers: { "x-forwarded-for": "1.2.3.4, 198.51.100.7" } })).toBe("198.51.100.7")
    expect(clientIpOf({ headers: {}, socket: { remoteAddress: "::ffff:203.0.113.9" } })).toBe("203.0.113.9")
  })

  it("treats loopback and private callers (the storefront server) as unknown", () => {
    expect(clientIpOf({ headers: { "x-real-ip": "127.0.0.1", "x-forwarded-for": "127.0.0.1" }, socket: { remoteAddress: "127.0.0.1" } })).toBeNull()
    expect(clientIpOf({ headers: { "x-forwarded-for": "10.0.0.4" } })).toBeNull()
    expect(clientIpOf({ headers: { "x-real-ip": "not-an-ip" } })).toBeNull()
    for (const ip of ["192.168.1.1", "172.16.0.1", "169.254.1.1", "::1", "fd00::1", "fe80::1", "0.0.0.0"]) {
      expect(isPublicIp(ip)).toBe(false)
    }
    expect(isPublicIp("2001:db8::1")).toBe(true)
  })

  it("keeps the checkout IP per cart, server-side, for a few minutes", async () => {
    const now = Date.now()
    await rememberCheckoutIp("cart_ip_1", "203.0.113.5", now)
    expect(await checkoutIpDigestFor("cart_ip_1", now + 1000)).toBe(ipDigest("203.0.113.5"))
    expect(await checkoutIpDigestFor("cart_ip_1", now + 6 * 60_000)).toBeNull()
    expect(await checkoutIpDigestFor("cart_unknown", now)).toBeNull()
  })

  it("the complete middleware records the caller for the cart and never blocks", async () => {
    const next = jest.fn()
    await recordCheckoutClientIp({ params: { id: "cart_ip_2" }, headers: { "x-real-ip": "198.51.100.42" } } as never, {} as never, next)
    expect(next).toHaveBeenCalledWith()
    expect(await checkoutIpDigestFor("cart_ip_2")).toBe(ipDigest("198.51.100.42"))
  })

  it("digests never contain the address", () => {
    expect(ipDigest("203.0.113.5")).toMatch(/^[0-9a-f]{32}$/)
    expect(ipDigest("203.0.113.5")).not.toBe(ipDigest("203.0.113.6"))
  })
})

describe("rate limiter", () => {
  it("allows max hits per window, then refuses until the window ends", async () => {
    const limiter = new FixedWindowLimiter(60_000, 3)
    const t = 1_000_000
    expect(await Promise.all([1, 2, 3].map(async () => (await limiter.hit("k", t)).allowed))).toEqual([true, true, true])
    const refused = await limiter.hit("k", t + 10_000)
    expect(refused).toEqual({ allowed: false, retryAfterMs: 50_000 })
    expect((await limiter.hit("other", t)).allowed).toBe(true)
    expect((await limiter.hit("k", t + 60_000)).allowed).toBe(true)
  })

  it("middleware answers 429 with Retry-After and skips rules without a key", async () => {
    const mw = rateLimit([
      { limiter: new FixedWindowLimiter(60_000, 1), key: (req) => `order:${req.params.id}` },
      { limiter: new FixedWindowLimiter(60_000, 1), key: () => null },
    ])
    const res = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() }
    const next = jest.fn()
    await mw({ params: { id: "order_1" } } as never, res as never, next)
    await mw({ params: { id: "order_1" } } as never, res as never, next)
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.setHeader).toHaveBeenCalledWith("Retry-After", expect.any(String))
  })
})

describe("L5: strain_profile allow-list on store product routes", () => {
  const INTERNAL = ["updated_by", "data_source", "lab_updated_at", "lab_batch_id", "legacy_id", "batch_id", "created_at", "deleted_at", "is_vip_exclusive", "potency_level", "on_sale"]

  it("rewrites a wildcard into the explicit public fields", () => {
    const out = String(rewriteStrainProfileFields("*variants.calculated_price,+metadata,*strain_profile,*categories"))
    const parts = out.split(",")
    expect(parts).toContain("*variants.calculated_price")
    expect(parts).toContain("+metadata")
    expect(parts).toContain("*categories")
    expect(parts).not.toContain("*strain_profile")
    for (const field of PUBLIC_STRAIN_PROFILE_FIELDS) {
      expect(parts).toContain(`strain_profile.${field}`)
    }
    for (const field of INTERNAL) {
      expect(out).not.toContain(`strain_profile.${field}`)
    }
  })

  it("handles every way of asking for the relation, and drops internal columns asked for by name", () => {
    for (const ask of ["strain_profile", "+*strain_profile", "strain_profile.*", "+strain_profile.*"]) {
      const out = String(rewriteStrainProfileFields(ask))
      expect(out).toContain("strain_profile.thc_percentage")
      expect(out).not.toMatch(/\*|updated_by/)
    }
    expect(rewriteStrainProfileFields("strain_profile.updated_by,strain_profile.coa_url")).toBe("strain_profile.coa_url")
    expect(rewriteStrainProfileFields("+strain_profile.data_source,title")).toBe("title")
    expect(rewriteStrainProfileFields(["*strain_profile", "title"])).toContain("strain_profile.lab_name")
    expect(rewriteStrainProfileFields("-strain_profile")).toBe("-strain_profile")
  })

  it("leaves requests that do not touch strain_profile untouched", () => {
    expect(rewriteStrainProfileFields("*variants,+metadata")).toBe("*variants,+metadata")
    expect(rewriteStrainProfileFields(undefined)).toBeUndefined()
  })

  it("the middleware rewrites req.query.fields and allows the relation", () => {
    const req = { query: { fields: "*strain_profile" } } as never as { query: { fields: string }; allowed?: string[] }
    const next = jest.fn()
    allowStrainProfile(req as never, {} as never, next)
    expect(req.query.fields).not.toContain("*")
    expect(req.query.fields).toContain("strain_profile.effects")
    // Exact public paths only: never the relation itself (Medusa matches whole paths).
    expect(req.allowed).not.toContain("strain_profile")
    expect(req.allowed).toContain("strain_profile.coa_url")
    expect(req.allowed).not.toContain("strain_profile.updated_by")
    expect(req.allowed).toHaveLength(PUBLIC_STRAIN_PROFILE_FIELDS.length)
    expect(next).toHaveBeenCalled()
  })
})

describe("L6: open awaiting crypto submissions per client IP", () => {
  const ledgerWith = (awaiting: string[]) => ({
    listCryptoSessionStates: jest.fn(async (filter: Record<string, any>) =>
      (filter.payment_session_id as string[]).filter((id) => awaiting.includes(id)).map((id) => ({ payment_session_id: id }) as never)
    ),
  })

  it("refuses a new session once the IP holds the maximum of still-awaiting rows", async () => {
    const tracker = new AwaitingByIp()
    const now = Date.now()
    for (const id of ["s1", "s2", "s3"]) {
      await tracker.record("ip", id, now)
    }
    const ledger = ledgerWith(["s1", "s2", "s3"])
    expect(await mayOpenAwaiting({ tracker, ipKey: "ip", sessionId: "s4", ledger, max: 3, now })).toBe(false)
    // The same session may always re-submit.
    expect(await mayOpenAwaiting({ tracker, ipKey: "ip", sessionId: "s2", ledger, max: 3, now })).toBe(true)
    // Rows that confirmed or expired stop counting.
    expect(await mayOpenAwaiting({ tracker, ipKey: "ip", sessionId: "s4", ledger: ledgerWith(["s1"]), max: 3, now })).toBe(true)
    // Another IP is not affected, and entries age out after the 3 h window.
    expect(await mayOpenAwaiting({ tracker, ipKey: "other", sessionId: "s4", ledger, max: 3, now })).toBe(true)
    expect(await tracker.sessionsFor("ip", now + 3 * 3_600_000 + 1)).toEqual([])
  })
})
