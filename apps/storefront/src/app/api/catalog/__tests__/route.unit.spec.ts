/** @jest-environment node */
import { NextRequest } from "next/server"

const queryCatalogPage = jest.fn()
const getRequestShopperIp = jest.fn()
jest.mock("@lib/data/catalog-query", () => ({ queryCatalogPage: (...a: unknown[]) => queryCatalogPage(...a) }))
jest.mock("@lib/util/shopper-ip", () => ({ getRequestShopperIp: () => getRequestShopperIp() }))

import { GET } from "../route"

const call = (query: string) => GET(new NextRequest(`http://localhost/api/catalog${query}`))
let ipCounter = 0

beforeEach(() => {
  jest.clearAllMocks()
  getRequestShopperIp.mockImplementation(async () => `10.0.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`)
  queryCatalogPage.mockResolvedValue({ items: [], total: 0, offset: 0 })
})

describe("GET /api/catalog", () => {
  it("rejects a bad country or scope with 400 and never calls the catalog", async () => {
    expect((await call("?cc=usa")).status).toBe(400)
    expect((await call("?scope=category:")).status).toBe(400)
    expect((await call("?scope=../etc")).status).toBe(400)
    expect(queryCatalogPage).not.toHaveBeenCalled()
  })

  it.each(["flower/pre-rolls", "Flower", "a_b.c", "a:b:c", "a b", "花", "a".repeat(180)])("passes the exact handle %s to the catalog", async (handle) => {
    const scope = `category:${handle}`
    expect((await call(`?${new URLSearchParams({ scope })}`)).status).toBe(200)
    expect(queryCatalogPage.mock.calls.slice(-1)[0]?.[1]).toBe(scope)
  })

  it("answers 404 for an unknown scope target and never caches", async () => {
    queryCatalogPage.mockResolvedValue(null)
    const res = await call("?scope=brand:nope")
    expect(res.status).toBe(404)
    expect(res.headers.get("cache-control")).toBe("private, no-store")
  })

  it("clamps offset, limit and the search text, and asks for the short index", async () => {
    await call(`?offset=-5&limit=100000&q=${"x".repeat(500)}`)
    const [cc, scope, filters, opts] = queryCatalogPage.mock.calls[0]
    expect(cc).toBe("us")
    expect(scope).toBe("all")
    expect(filters.q).toHaveLength(120)
    expect(opts).toEqual({ offset: 0, limit: 96, memo: true })
    await call("?offset=999999999&limit=0")
    expect(queryCatalogPage.mock.calls[1][3]).toEqual({ offset: 100000, limit: 1, memo: true })
    await call("?offset=abc&limit=abc")
    expect(queryCatalogPage.mock.calls[2][3]).toEqual({ offset: 0, limit: 48, memo: true })
  })

  it("answers 503 when the catalog is unavailable", async () => {
    queryCatalogPage.mockRejectedValue(new Error("down"))
    expect((await call("")).status).toBe(503)
  })

  it("limits one address (429 with Retry-After) while another address still gets through", async () => {
    getRequestShopperIp.mockResolvedValue("192.0.2.77")
    let last = 200
    for (let i = 0; i < 100 && last !== 429; i++) last = (await call("")).status
    expect(last).toBe(429)
    const limited = await call("")
    expect(limited.headers.get("retry-after")).toBe("30")
    getRequestShopperIp.mockResolvedValue("192.0.2.78")
    expect((await call("")).status).toBe(200)
  })
})


it("gives missing-address callers a bounded 10x bucket without consuming a known address bucket", async () => {
  const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now())
  try {
    getRequestShopperIp.mockResolvedValue(undefined)
    for (let i = 0; i < 900; i++) expect((await call("")).status).toBe(200)
    expect((await call("")).status).toBe(429)
    getRequestShopperIp.mockResolvedValue("192.0.2.99")
    expect((await call("")).status).toBe(200)
  } finally {
    clock.mockRestore()
  }
}, 15_000)
