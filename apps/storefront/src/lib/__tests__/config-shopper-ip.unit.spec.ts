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
const pinned = jest.fn((): string | undefined => undefined)
const requestIp = jest.fn(async (): Promise<string | undefined> => "203.0.113.7")
jest.mock("@lib/util/shopper-ip", () => ({ getShopperIp: () => pinned(), getRequestShopperIp: () => requestIp() }))

import { sdk } from "../config"

const sentHeaders = () => (inner.mock.calls[0][1] as { headers: Record<string, string> }).headers

beforeEach(() => {
  jest.clearAllMocks()
  pinned.mockReturnValue(undefined)
  requestIp.mockResolvedValue("203.0.113.7")
})

describe("sdk fetch forwards the shopper address", () => {
  it.each([
    ["deals quote", "/store/deals/quote", "POST"],
    ["payment pricing", "/store/carts/c1/payment-pricing", "POST"],
    ["store credit", "/store/carts/c1/store-credit", "GET"],
    ["loyalty read", "/store/customers/me/loyalty", "GET"],
  ])("forwards it on an uncached %s call outside withShopperIp", async (_name, path, method) => {
    await sdk.client.fetch(path, { method, cache: "no-store" } as never)
    expect(sentHeaders()["x-forwarded-for"]).toBe("203.0.113.7")
  })

  it("prefers the address pinned by withShopperIp", async () => {
    pinned.mockReturnValue("198.51.100.9")
    await sdk.client.fetch("/auth/customer/emailpass", { method: "POST" } as never)
    expect(sentHeaders()["x-forwarded-for"]).toBe("198.51.100.9")
    expect(requestIp).not.toHaveBeenCalled()
  })

  it("never reads request headers or sends an address for a cached, shared call", async () => {
    await sdk.client.fetch("/store/products", { method: "GET", next: { revalidate: 60, tags: ["x"] } } as never)
    expect(requestIp).not.toHaveBeenCalled()
    expect(sentHeaders()["x-forwarded-for"]).toBeUndefined()
  })

  it("sends no header when there is no request context", async () => {
    requestIp.mockResolvedValue(undefined)
    await sdk.client.fetch("/store/carts/c1", { method: "GET", cache: "no-store" } as never)
    expect(sentHeaders()["x-forwarded-for"]).toBeUndefined()
  })

  it("lets a caller's own header win", async () => {
    await sdk.client.fetch("/store/carts/c1", { method: "GET", cache: "no-store", headers: { "x-forwarded-for": "192.0.2.1" } } as never)
    expect(sentHeaders()["x-forwarded-for"]).toBe("192.0.2.1")
  })
})

it("trusts only this write's refusal marker, and never an arbitrary SDK message", async () => {
  const { messageOf } = await import("@lib/util/action-result")
  let previous = ""
  const request = () => sdk.client.fetch("/store/carts/c1", { method: "POST" }).catch((err) => messageOf(err, "Retry"))
  inner.mockImplementationOnce(async (_url, init) => {
    previous = (init as { headers: Record<string, string> }).headers["x-rf-refusal"]
    throw Object.assign(new Error(previous + "Choose another size."), { status: 400 })
  })
  expect(await request()).toBe("Choose another size.")
  expect(previous).toHaveLength(36)
  inner.mockRejectedValueOnce(Object.assign(new Error(previous + "private"), { status: 400 }))
  expect(await request()).toBe("Retry")
})

it("carries the server's password sentence from the register route to the form", async () => {
  const { messageOf } = await import("@lib/util/action-result")
  inner.mockImplementationOnce(async (_url, init) => {
    throw Object.assign(new Error((init as { headers: Record<string, string> }).headers["x-rf-refusal"] + "Use at least 8 characters."), { status: 400 })
  })
  const text = await sdk.client.fetch("/auth/customer/emailpass/register", { method: "POST" }).catch((err) => messageOf(err, "Retry"))
  expect(text).toBe("Use at least 8 characters.")
})
