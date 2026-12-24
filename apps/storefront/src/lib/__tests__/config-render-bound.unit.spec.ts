/**
 * @jest-environment node
 */
const inner = jest.fn(async (..._args: unknown[]) => ({}))
jest.mock("@medusajs/js-sdk", () => ({
  __esModule: true,
  default: class {
    client = { fetch: (...args: unknown[]) => inner(...args) }
  },
}))
jest.mock("@lib/util/get-locale-header", () => ({ getLocaleHeader: async () => ({}) }))
jest.mock("@lib/util/backend-url", () => ({ getRuntimeBackendUrl: () => "http://localhost:9" }))
jest.mock("@lib/util/shopper-ip", () => ({ getShopperIp: () => undefined, getRequestShopperIp: async () => undefined }))

import { sdk } from "../config"
import { CATALOG_FETCH_MAX_MS } from "../util/render-deadline"

// Review round 1, finding 2: every shared read a catalog render makes (page, layout, header, footer) is bounded by
// the render deadline at the one place they all pass through; personal calls (cart, payment) are never cut short.

beforeEach(() => inner.mockClear())
const initOf = (i: number) => inner.mock.calls[i][1] as { signal?: AbortSignal }

it("gives a shared catalog read a signal that ends within the render budget", async () => {
  jest.useFakeTimers()
  await sdk.client.fetch("/store/product-categories", { method: "GET", next: { revalidate: 300, tags: ["categories"] }, cache: "force-cache" } as never)
  const signal = initOf(0).signal!
  expect(signal).toBeInstanceOf(AbortSignal)
  expect(signal.aborted).toBe(false)
  jest.useRealTimers()
})

it("keeps the caller's own signal working inside the bound", async () => {
  const caller = new AbortController()
  await sdk.client.fetch("/store/products", { method: "GET", cache: "force-cache", signal: caller.signal } as never)
  const signal = initOf(0).signal!
  expect(signal).not.toBe(caller.signal)
  caller.abort(new Error("stop"))
  expect(signal.aborted).toBe(true)
})

it("ends a shared read at the latest after CATALOG_FETCH_MAX_MS", async () => {
  await sdk.client.fetch("/store/regions", { method: "GET", cache: "force-cache" } as never)
  const signal = initOf(0).signal!
  await new Promise((r) => setTimeout(r, CATALOG_FETCH_MAX_MS + 200))
  expect(signal.aborted).toBe(true)
}, CATALOG_FETCH_MAX_MS + 3000)

it("never adds a time limit to a personal call such as a cart or payment write", async () => {
  await sdk.client.fetch("/store/payment-collections", { method: "POST", body: {} } as never)
  await sdk.client.fetch("/store/carts/c1", { method: "GET", cache: "no-store" } as never)
  expect(initOf(0).signal).toBeUndefined()
  expect(initOf(1).signal).toBeUndefined()
})
