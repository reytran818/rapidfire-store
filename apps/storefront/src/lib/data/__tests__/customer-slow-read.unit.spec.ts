/**
 * @jest-environment node
 */
// Review round 2, finding 2: the render budget is for PUBLIC catalog reads only. The signed-in account read is a cached
// (force-cache), authenticated, per-customer read; a slow answer (9 s) must still arrive. If it were cut at the 8 s
// catalog limit, retrieveCustomer would return null and the account page would render the sign-in slot.

const inner = jest.fn()
jest.mock("@medusajs/js-sdk", () => {
  class FetchError extends Error {}
  return {
    __esModule: true,
    FetchError,
    default: class {
      client = { fetch: (...args: unknown[]) => inner(...args) }
      auth = {}
      store = {}
    },
  }
})
jest.mock("@lib/util/get-locale-header", () => ({ getLocaleHeader: async () => ({}) }))
jest.mock("@lib/util/backend-url", () => ({ getRuntimeBackendUrl: () => "http://backend.example.com" }))
jest.mock("@lib/util/shopper-ip", () => ({
  getShopperIp: () => undefined,
  getRequestShopperIp: async () => undefined,
  withShopperIp: (fn: () => unknown) => fn(),
}))
jest.mock("@lib/social/server", () => ({ finishPendingSocialLink: jest.fn() }))
jest.mock("../email-preferences", () => ({ requestMarketingOptIn: jest.fn() }))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("next/navigation", () => ({ redirect: jest.fn() }))
jest.mock("../cookies", () => ({
  getAuthHeaders: async () => ({ authorization: "Bearer example-token" }),
  getCacheOptions: async () => ({ tags: ["customers-example"] }),
  getCacheTag: async () => "customers-example",
  getCartId: async () => undefined,
  getPendingCustomer: async () => undefined,
  removeAuthToken: jest.fn(),
  removeCartId: jest.fn(),
  removePendingCustomer: jest.fn(),
  setAuthToken: jest.fn(),
  setPendingCustomer: jest.fn(),
}))

import { retrieveCustomer } from "../customer"
import { CATALOG_FETCH_MAX_MS } from "../../util/render-deadline"

const SLOW_MS = 9_000

beforeEach(() => {
  inner.mockReset()
  // Like a real fetch: honours an abort signal if one is passed, else answers after SLOW_MS.
  inner.mockImplementation(
    (_input: string, init?: { signal?: AbortSignal }) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve({ customer: { id: "cus_example" } }), SLOW_MS)
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer)
          reject(init.signal!.reason)
        })
      })
  )
})

it("keeps a 9 s signed-in account read alive and returns the customer", async () => {
  expect(SLOW_MS).toBeGreaterThan(CATALOG_FETCH_MAX_MS)
  const customer = await retrieveCustomer()
  expect(customer).toEqual({ id: "cus_example" })
  const [path, init] = inner.mock.calls[0]
  expect(path).toBe("/store/customers/me")
  expect(init.cache).toBe("force-cache")
  expect(init.signal).toBeUndefined()
  expect(init.dispatcher).toBeUndefined()
}, SLOW_MS + 5_000)
