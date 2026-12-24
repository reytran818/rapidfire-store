const getLocaleHeader = jest.fn(async () => ({ "x-medusa-locale": "en-US" }))
jest.mock("@lib/util/get-locale-header", () => ({ getLocaleHeader: () => getLocaleHeader() }))
const inner = jest.fn(async (..._args: unknown[]) => ({}))
jest.mock("@medusajs/js-sdk", () => ({
  __esModule: true,
  default: class {
    client = { fetch: (...args: unknown[]) => inner(...args) }
  },
}))
jest.mock("@lib/util/backend-url", () => ({ getRuntimeBackendUrl: () => "http://localhost:9" }))
jest.mock("@lib/util/shopper-ip", () => ({ getShopperIp: () => undefined, getRequestShopperIp: async () => undefined }))

import { sdk, usesDataCache } from "../config"

beforeEach(() => jest.clearAllMocks())

describe("usesDataCache", () => {
  it("recognises the options that put a fetch in Next's shared data cache", () => {
    expect(usesDataCache({ cache: "force-cache" } as never)).toBe(true)
    expect(usesDataCache({ next: { revalidate: 60 } } as never)).toBe(true)
    expect(usesDataCache({ next: { tags: ["catalog:list"] } } as never)).toBe(true)
    expect(usesDataCache({ cache: "no-store" } as never)).toBe(false)
    expect(usesDataCache({ next: { tags: [] } } as never)).toBe(false)
    expect(usesDataCache(undefined)).toBe(false)
  })
})

describe("sdk fetch locale header", () => {
  it("does not read the shopper's locale cookie for a cached, shared fetch (it would make the page dynamic)", async () => {
    await sdk.client.fetch("/store/products", { method: "GET", next: { revalidate: 60, tags: ["x"] }, cache: "force-cache" } as never)
    expect(getLocaleHeader).not.toHaveBeenCalled()
    expect(JSON.stringify(inner.mock.calls[0][1])).not.toContain("x-medusa-locale")
  })

  it("still sends the locale for a per-shopper (uncached) call", async () => {
    await sdk.client.fetch("/store/carts/c1", { method: "GET", cache: "no-store" } as never)
    expect(getLocaleHeader).toHaveBeenCalledTimes(1)
    expect((inner.mock.calls[0][1] as { headers: Record<string, string> }).headers["x-medusa-locale"]).toBe("en-US")
  })
})
