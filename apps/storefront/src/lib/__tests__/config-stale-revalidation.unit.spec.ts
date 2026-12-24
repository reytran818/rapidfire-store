/**
 * @jest-environment node
 */
jest.mock("@lib/util/get-locale-header", () => ({ getLocaleHeader: async () => ({}) }))
jest.mock("@lib/util/backend-url", () => ({ getRuntimeBackendUrl: () => "http://backend.example.com" }))
jest.mock("@lib/util/shopper-ip", () => ({ getShopperIp: () => undefined, getRequestShopperIp: async () => undefined }))

import { createPatchedFetcher } from "next/dist/server/lib/patch-fetch"
import { sdk } from "../config"
import { CATALOG_FETCH_MAX_MS } from "../util/render-deadline"
import { resetCatalogDispatcher } from "../util/catalog-transport"

// Review round 2, finding 1: during a page revalidation Next re-fetches a stale data-cache entry WITHOUT the request's
// abort signal (next/dist/server/lib/patch-fetch.js, doOriginalFetch(isStale): "don't pass through signal when
// revalidating"). The reviewer's case: the category metadata cache entry has expired, /store/product-categories
// stalls, the product reads answer. The render must still end the stalled read at its deadline, and the backend
// request itself must carry a transport bound.

const GLOBAL_DISPATCHER = Symbol.for("undici.globalDispatcher.1")
class Agent {
  constructor(public options: { headersTimeout: number; bodyTimeout: number }) {}
}

type Init = RequestInit & { dispatcher?: Agent; next?: unknown }
const originCalls: { url: string; init: Init }[] = []

function originFetch(input: RequestInfo | URL, init?: Init): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input)
  originCalls.push({ url, init: init ?? {} })
  if (url.startsWith("data:")) return Promise.resolve(new Response(""))
  if (url.includes("/store/product-categories")) {
    // A stalled backend: answers only if the request is aborted (it never is on the stale path).
    return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))
  }
  return Promise.resolve(Response.json({ products: [{ id: "prod_1" }], count: 1 }))
}

const staleEntry = (body: unknown) => ({
  isStale: true,
  value: {
    kind: "FETCH",
    data: { headers: {}, body: Buffer.from(JSON.stringify(body)).toString("base64"), status: 200, url: "" },
    revalidate: 300,
  },
})

function workStore() {
  return {
    route: "/[countryCode]/categories/[...category]",
    isRevalidate: true, // the page itself is being revalidated: stale fetch entries are re-fetched in the foreground
    isOnDemandRevalidate: false,
    isDraftMode: false,
    isStaticGeneration: false,
    forceStatic: false,
    fetchCache: undefined,
    pendingRevalidates: {} as Record<string, unknown>,
    incrementalCache: {
      generateCacheKey: async (url: string) => url,
      lock: async () => async () => undefined,
      get: async () => staleEntry({ product_categories: [{ id: "pcat_old" }], products: [] }),
      set: async () => undefined,
    },
  }
}

let restoreFetch: typeof fetch
let store: ReturnType<typeof workStore>

beforeEach(() => {
  originCalls.length = 0
  store = workStore()
  restoreFetch = globalThis.fetch
  const patched = createPatchedFetcher(originFetch as typeof fetch, {
    workAsyncStorage: { getStore: () => store },
    workUnitAsyncStorage: { getStore: () => undefined },
  } as never)
  globalThis.fetch = patched as typeof fetch
  ;(globalThis as Record<symbol, unknown>)[GLOBAL_DISPATCHER] = new Agent({ headersTimeout: 300_000, bodyTimeout: 300_000 })
  resetCatalogDispatcher()
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] })
})

afterEach(() => {
  jest.useRealTimers()
  globalThis.fetch = restoreFetch
  delete (globalThis as Record<symbol, unknown>)[GLOBAL_DISPATCHER]
})

const categoryRead = () =>
  sdk.client.fetch("/store/product-categories", {
    method: "GET",
    query: { handle: "flower", fields: "id,name,handle" },
    next: { revalidate: 300, tags: ["catalog:all", "categories"] },
    cache: "force-cache",
  } as never)

const productRead = () =>
  sdk.client.fetch("/store/products", {
    method: "GET",
    query: { limit: 12 },
    next: { revalidate: 60, tags: ["catalog:list"] },
    cache: "force-cache",
  } as never)

it("goes through Next's stale revalidation path, which drops the signal", async () => {
  await productRead()
  const call = originCalls.find((c) => c.url.includes("/store/products"))!
  expect(call).toBeDefined()
  expect(call.init.signal).toBeUndefined()
})

it("ends a stalled category read at the deadline while the product reads still answer", async () => {
  const outcome = categoryRead().then(
    () => "resolved",
    (error: Error) => error.message
  )
  await expect(productRead()).resolves.toMatchObject({ products: [{ id: "prod_1" }] })

  let settled: string | undefined
  void outcome.then((o) => (settled = o))
  await jest.advanceTimersByTimeAsync(CATALOG_FETCH_MAX_MS - 100)
  expect(settled).toBeUndefined()
  await jest.advanceTimersByTimeAsync(200)
  expect(settled).toMatch(/timed out/)
})

it("passes a transport bound on the stale re-fetch even though the signal is gone", async () => {
  void categoryRead().catch(() => undefined)
  await jest.advanceTimersByTimeAsync(0)
  const call = originCalls.find((c) => c.url.includes("/store/product-categories"))!
  expect(call.init.signal).toBeUndefined()
  expect(call.init.dispatcher).toBeInstanceOf(Agent)
  expect(call.init.dispatcher!.options).toEqual({ headersTimeout: CATALOG_FETCH_MAX_MS, bodyTimeout: CATALOG_FETCH_MAX_MS })
  await jest.advanceTimersByTimeAsync(CATALOG_FETCH_MAX_MS + 100)
})

it("never hands a plain Agent to a store whose global dispatcher is a proxy", async () => {
  class ProxyAgent {}
  ;(globalThis as Record<symbol, unknown>)[GLOBAL_DISPATCHER] = new ProxyAgent()
  resetCatalogDispatcher()
  await productRead()
  const call = originCalls.find((c) => c.url.includes("/store/products"))!
  expect(call.init.dispatcher).toBeUndefined()
})
