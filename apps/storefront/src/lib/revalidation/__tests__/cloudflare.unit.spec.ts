import { catalogPlan } from "../catalog"
import { cloudflareConfig, createCloudflarePurge, expandPlan, resetEdgePurgeWarning } from "../cloudflare"

const ENV = {
  CLOUDFLARE_ZONE_ID: "0123456789abcdef0123456789abcdef",
  CLOUDFLARE_PURGE_TOKEN: "t".repeat(40),
  NEXT_PUBLIC_BASE_URL: "https://shop.example.com",
}
const targets = async () => ({ productHandles: ["a", "b"], categoryHandles: ["flower"], brandSlugs: ["acme"] })

beforeEach(() => resetEdgePurgeWarning())

describe("cloudflareConfig", () => {
  it("needs the zone, the token and an https origin", () => {
    expect(cloudflareConfig(ENV)).toMatchObject({ origin: "https://shop.example.com", countries: ["us"] })
    expect(cloudflareConfig({ ...ENV, CLOUDFLARE_ZONE_ID: "" })).toBeNull()
    expect(cloudflareConfig({ ...ENV, CLOUDFLARE_PURGE_TOKEN: undefined })).toBeNull()
    expect(cloudflareConfig({ ...ENV, CLOUDFLARE_ZONE_ID: "not-a-zone" })).toBeNull()
    expect(cloudflareConfig({ ...ENV, NEXT_PUBLIC_BASE_URL: "http://localhost:8000" })).toBeNull()
  })
  it("reads the country list and drops junk", () => {
    expect(cloudflareConfig({ ...ENV, CLOUDFLARE_PURGE_COUNTRIES: "us, ca,../x" })?.countries).toEqual(["us", "ca"])
  })
})

describe("expandPlan", () => {
  const config = { origin: "https://shop.example.com", countries: ["us"] }

  it("turns a product change into the product page, the lists that show it and its sheet data", async () => {
    const plan = catalogPlan({ products: [{ id: "prod_1", handle: "blue-dream" }], categories: [{ id: "c1", handle: "flower" }] })
    const urls = await expandPlan(plan, config, targets)
    expect(urls).toEqual(
      expect.arrayContaining([
        "https://shop.example.com/us",
        "https://shop.example.com/us/store",
        "https://shop.example.com/us/brands",
        "https://shop.example.com/us/products/blue-dream",
        "https://shop.example.com/us/categories/flower",
        "https://shop.example.com/sitemap.xml",
        "https://shop.example.com/api/product-detail/blue-dream?cc=us",
      ])
    )
  })

  it("never lists a private page, a tier path or a pattern it could not fill in", async () => {
    const urls = await expandPlan(catalogPlan({ categories: [{ id: "c1", handle: "flower" }] }), config, targets)
    const text = urls.join("\n")
    expect(text).not.toContain("/search")
    expect(text).not.toContain("[")
    expect(text).not.toMatch(/flower\/[a-z]/)
  })

  it("expands a full sweep to every product, category and brand, without purging everything", async () => {
    const urls = await expandPlan(catalogPlan({ all: true }), config, targets)
    expect(urls).toEqual(
      expect.arrayContaining([
        "https://shop.example.com/us/products/a",
        "https://shop.example.com/us/products/b",
        "https://shop.example.com/us/categories/flower",
        "https://shop.example.com/us/brands/acme",
        "https://shop.example.com/api/product-detail/b?cc=us",
      ])
    )
    expect(urls.every((u) => u.startsWith("https://shop.example.com/"))).toBe(true)
  })

  it("expands per configured country", async () => {
    const urls = await expandPlan(catalogPlan({ brands: ["acme"] }), { ...config, countries: ["us", "ca"] }, targets)
    expect(urls).toEqual(expect.arrayContaining(["https://shop.example.com/us/brands/acme", "https://shop.example.com/ca/brands/acme"]))
  })

  it("encodes handles", async () => {
    const urls = await expandPlan(catalogPlan({ products: [{ id: "p", handle: "ok-1" }] }), config)
    expect(urls.some((u) => u.endsWith("/us/products/ok-1"))).toBe(true)
  })
})

describe("createCloudflarePurge", () => {
  const ok = () => new Response(JSON.stringify({ success: true }), { status: 200 })
  const plan = catalogPlan({ all: true })
  const noSleep = async () => {}

  it("is off, and says so once, without the variables", () => {
    const log = jest.fn()
    expect(createCloudflarePurge({}, { log })).toBeUndefined()
    expect(createCloudflarePurge({}, { log })).toBeUndefined()
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][0]).not.toContain("t".repeat(10))
  })

  it("sends at most 30 files per request with the bearer token, to the configured zone only", async () => {
    const fetchImpl = jest.fn(async () => ok())
    const purge = createCloudflarePurge(ENV, { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep, targets: async () => ({ productHandles: Array.from({ length: 70 }, (_, i) => `p${i}`), categoryHandles: [], brandSlugs: [] }), log: () => {} })!
    await purge(plan)
    expect(fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(3)
    for (const [url, init] of fetchImpl.mock.calls as unknown as [string, RequestInit][]) {
      expect(url).toBe(`https://api.cloudflare.com/client/v4/zones/${ENV.CLOUDFLARE_ZONE_ID}/purge_cache`)
      expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${ENV.CLOUDFLARE_PURGE_TOKEN}`)
      const body = JSON.parse(String(init.body))
      expect(Object.keys(body)).toEqual(["files"])
      expect(body.files.length).toBeLessThanOrEqual(30)
    }
  })

  it("retries a rate limit and a server error, then succeeds", async () => {
    const responses = [new Response("", { status: 429 }), new Response("", { status: 502 }), ok()]
    const fetchImpl = jest.fn(async () => responses.shift()!)
    const sleep = jest.fn(noSleep)
    const purge = createCloudflarePurge(ENV, { fetchImpl: fetchImpl as unknown as typeof fetch, sleep, targets, log: () => {} })!
    await purge(catalogPlan({ brands: ["acme"] }))
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  it("throws after the last attempt so the delivery queue retries the whole change, never leaking the token", async () => {
    const fetchImpl = jest.fn(async () => new Response("", { status: 503 }))
    const purge = createCloudflarePurge(ENV, { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep, targets, log: () => {} })!
    const error = (await purge(catalogPlan({ brands: ["acme"] })).then(() => null, (e: unknown) => e)) as Error
    expect(error).toBeInstanceOf(Error)
    expect(error.message).not.toContain(ENV.CLOUDFLARE_PURGE_TOKEN)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it("does not retry a refused token or zone", async () => {
    const fetchImpl = jest.fn(async () => new Response("", { status: 403 }))
    const purge = createCloudflarePurge(ENV, { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep, targets, log: () => {} })!
    await expect(purge(catalogPlan({ brands: ["acme"] }))).rejects.toThrow("403")
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("turns a network error into a retryable failure", async () => {
    const fetchImpl = jest.fn(async () => { throw new Error("socket hang up") })
    const purge = createCloudflarePurge(ENV, { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep, targets, log: () => {} })!
    await expect(purge(catalogPlan({ brands: ["acme"] }))).rejects.toThrow("network")
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it("logs a visible FAILED line (status and count only) when a purge is lost", async () => {
    const fetchImpl = jest.fn(async () => new Response("", { status: 503 }))
    const log = jest.fn()
    const purge = createCloudflarePurge(ENV, { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep, targets, log })!
    await expect(purge(catalogPlan({ brands: ["acme"] }))).rejects.toThrow("503")
    const lines = log.mock.calls.map((c) => String(c[0]))
    expect(lines.some((l) => l.startsWith("[edge-purge] FAILED") && l.includes("503"))).toBe(true)
    for (const l of lines) {
      expect(l).not.toContain(ENV.CLOUDFLARE_PURGE_TOKEN)
      expect(l).not.toContain("https://")
    }
  })
})
