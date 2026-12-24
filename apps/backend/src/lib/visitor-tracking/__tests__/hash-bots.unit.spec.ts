import { createHash } from "node:crypto"
import { isBotUserAgent } from "../bots"
import { visitorHashSecret } from "../config"
import { hashIp, hashSignal, hashUserAgent } from "../hash"
import { parseUserAgent } from "../ua"
import { geoFromHeaders } from "../geo"

const SECRET = "test-secret-0123456789"

describe("visitor tracking: keyed hashes", () => {
  it("is deterministic, 32 hex characters, and never contains the input", () => {
    const a = hashIp(SECRET, "203.0.113.9")
    expect(a).toMatch(/^[a-f0-9]{32}$/)
    expect(a).toBe(hashIp(SECRET, "203.0.113.9"))
    expect(a).not.toContain("203")
  })

  it("depends on the secret and on the label", () => {
    expect(hashIp(SECRET, "203.0.113.9")).not.toBe(hashIp("another-secret-0123456", "203.0.113.9"))
    expect(hashIp(SECRET, "x")).not.toBe(hashUserAgent(SECRET, "x"))
  })

  it("is not a plain unkeyed digest (cannot be recomputed from a guessed address)", () => {
    const plain = createHash("sha256").update("ip:203.0.113.9").digest("hex").slice(0, 32)
    expect(hashIp(SECRET, "203.0.113.9")).not.toBe(plain)
  })

  it("returns null for empty input or no key, never a hash of nothing", () => {
    expect(hashIp(SECRET, null)).toBeNull()
    expect(hashIp(SECRET, "  ")).toBeNull()
    expect(hashSignal("", "ip", "1.2.3.4")).toBeNull()
  })

  it("requires VISITOR_HASH_SECRET in production and derives a dev key otherwise", () => {
    expect(visitorHashSecret({ NODE_ENV: "production", JWT_SECRET: "x".repeat(30) })).toBeNull()
    expect(visitorHashSecret({ NODE_ENV: "production", VISITOR_HASH_SECRET: "short" })).toBeNull()
    expect(visitorHashSecret({ NODE_ENV: "production", VISITOR_HASH_SECRET: "a-long-enough-secret-value" })).toBe("a-long-enough-secret-value")
    expect(visitorHashSecret({ NODE_ENV: "development", JWT_SECRET: "supersecret" })).toMatch(/^[a-f0-9]{64}$/)
    expect(visitorHashSecret({ NODE_ENV: "development" })).toBeNull()
  })
})

describe("visitor tracking: bot filtering", () => {
  const humans = [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0",
    "Mozilla/5.0 (Android 14; Mobile; rv:125.0) Gecko/125.0 Firefox/125.0",
    "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36 DuckDuckGo/5",
  ]
  const bots = [
    "",
    "curl/8.4.0",
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "Mozilla/5.0 (Linux; Android 11; moto g power) AppleWebKit/537.36 Chrome/109 Mobile Safari/537.36 Chrome-Lighthouse",
    "python-requests/2.31.0",
    "Go-http-client/1.1",
    "UptimeRobot/2.0",
    "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)",
    "ClaudeBot/1.0",
  ]
  it.each(humans)("keeps a real browser: %s", (ua) => expect(isBotUserAgent(ua)).toBe(false))
  it.each(bots)("drops a bot or tool: %s", (ua) => expect(isBotUserAgent(ua)).toBe(true))
  it("drops a missing agent", () => {
    expect(isBotUserAgent(undefined)).toBe(true)
    expect(isBotUserAgent(null)).toBe(true)
  })
})

describe("visitor tracking: device and geo", () => {
  it("reads device, browser and OS from the agent", () => {
    expect(parseUserAgent(humans0()).device_type).toBe("mobile")
    expect(parseUserAgent(humans0())).toMatchObject({ browser: "Safari", os: "iOS" })
    expect(parseUserAgent("Mozilla/5.0 (Windows NT 10.0) Chrome/124 Safari/537.36 Edg/124")).toMatchObject({ browser: "Edge", os: "Windows", device_type: "desktop" })
    expect(parseUserAgent("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Safari").device_type).toBe("tablet")
  })

  it("reads Cloudflare location headers and nothing else", () => {
    expect(geoFromHeaders({ "cf-ipcountry": "us", "cf-region": "California", "cf-ipcity": "Los%20Angeles" })).toEqual({
      country: "US",
      region: "California",
      city: "Los Angeles",
    })
    expect(geoFromHeaders({ "cf-ipcountry": "XX" }).country).toBeNull()
    expect(geoFromHeaders({ "cf-ipcountry": "T1" }).country).toBeNull()
    expect(geoFromHeaders({})).toEqual({ country: null, region: null, city: null })
  })

  it("strips markup and caps length in geo values", () => {
    const g = geoFromHeaders({ "cf-ipcity": "<script>alert(1)</script>" + "x".repeat(200) })
    expect(g.city).not.toContain("<")
    expect(g.city!.length).toBeLessThanOrEqual(80)
  })
})

function humans0() {
  return "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"
}
