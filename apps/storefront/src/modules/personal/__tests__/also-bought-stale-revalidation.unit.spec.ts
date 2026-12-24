/**
 * @jest-environment node
 */
jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/util/backend-url", () => ({ getRuntimeBackendUrl: () => "http://backend.example.com" }))
jest.mock("../rec-section", () => ({ __esModule: true, default: () => null }))

import { createPatchedFetcher } from "next/dist/server/lib/patch-fetch"
import AlsoBoughtSection from "../also-bought-section"
import { CATALOG_FETCH_MAX_MS } from "@lib/util/render-deadline"
import { resetCatalogDispatcher } from "@lib/util/catalog-transport"
import { getAlsoBoughtForPage } from "@lib/data/also-bought-server"
import { RAIL_BUDGET_MS } from "@lib/util/rail-budget"

// Review round 3, open finding: the product page's server-rendered "Customers also bought" rail was bounded only by an
// abort signal. During a page revalidation Next re-fetches a stale data-cache entry WITHOUT that signal
// (next/dist/server/lib/patch-fetch.js, doOriginalFetch(isStale)), so a stalled /store/recommendations/also-bought held
// the product page regeneration with no limit. The rail must give up at the render deadline and render empty, and the
// backend request itself must carry the transport bound.

const GLOBAL_DISPATCHER = Symbol.for("undici.globalDispatcher.1")
class Agent {
  constructor(public options: { headersTimeout: number; bodyTimeout: number }) {}
}

type Init = RequestInit & { dispatcher?: Agent }
const originCalls: { url: string; init: Init }[] = []
let stall = true

function originFetch(input: RequestInfo | URL, init?: Init): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input)
  originCalls.push({ url, init: init ?? {} })
  if (url.startsWith("data:")) return Promise.resolve(new Response(""))
  if (stall) {
    // A stalled backend: answers only if the request is aborted (it never is on the stale path).
    return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))
  }
  return Promise.resolve(Response.json({ items: [{ id: "prod_2", title: "Fresh", basis: "co_purchase" }] }))
}

const staleEntry = {
  isStale: true,
  value: {
    kind: "FETCH",
    data: { headers: {}, body: Buffer.from(JSON.stringify({ items: [] })).toString("base64"), status: 200, url: "" },
    revalidate: 600,
  },
}

function workStore() {
  return {
    route: "/[countryCode]/products/[handle]",
    isRevalidate: true, // the product page itself is being regenerated: stale entries are re-fetched in the foreground
    isOnDemandRevalidate: false,
    isDraftMode: false,
    isStaticGeneration: false,
    forceStatic: false,
    fetchCache: undefined,
    pendingRevalidates: {} as Record<string, unknown>,
    incrementalCache: {
      generateCacheKey: async (url: string) => url,
      lock: async () => async () => undefined,
      get: async () => staleEntry,
      set: async () => undefined,
    },
  }
}

let restoreFetch: typeof fetch
let store: ReturnType<typeof workStore>

beforeEach(() => {
  originCalls.length = 0
  stall = true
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

type RailElement = { props: { cards: unknown[]; id: string } }

it("bounds the stale re-fetch itself at the render deadline", async () => {
  let cards: unknown[] | undefined
  void getAlsoBoughtForPage("prod_1", 12).then((c) => (cards = c))
  await jest.advanceTimersByTimeAsync(CATALOG_FETCH_MAX_MS - 100)
  expect(cards).toBeUndefined()
  await jest.advanceTimersByTimeAsync(200)
  expect(cards).toEqual([])
})

// Speed lane: the section does not wait for that deadline. A first product page render is answered only once the
// whole page rendered, so the rail renders empty after the rail budget (lib/util/rail-budget.ts).
it("renders the empty rail at the rail budget when the stale re-fetch stalls", async () => {
  let settled: RailElement | undefined
  void AlsoBoughtSection({ productId: "prod_1" }).then((el) => (settled = el as unknown as RailElement))

  await jest.advanceTimersByTimeAsync(RAIL_BUDGET_MS - 100)
  expect(settled).toBeUndefined()
  await jest.advanceTimersByTimeAsync(200)
  expect(settled).toBeDefined()
  expect(settled!.props.id).toBe("also-bought")
  expect(settled!.props.cards).toEqual([])
})

it("passes a transport bound on the stale re-fetch even though the signal is gone", async () => {
  void AlsoBoughtSection({ productId: "prod_1" })
  await jest.advanceTimersByTimeAsync(0)
  const call = originCalls.find((c) => c.url.includes("/store/recommendations/also-bought"))!
  expect(call).toBeDefined()
  expect(call.init.signal).toBeUndefined()
  expect(call.init.dispatcher).toBeInstanceOf(Agent)
  expect(call.init.dispatcher!.options).toEqual({ headersTimeout: CATALOG_FETCH_MAX_MS, bodyTimeout: CATALOG_FETCH_MAX_MS })
  await jest.advanceTimersByTimeAsync(CATALOG_FETCH_MAX_MS + 100)
})

it("still renders the backend's cards when it answers, under the recommendations tag", async () => {
  stall = false
  const el = (await AlsoBoughtSection({ productId: "prod_1" })) as unknown as RailElement
  expect(el.props.cards).toEqual([{ id: "prod_2", title: "Fresh", basis: "co_purchase" }])
  const call = originCalls.find((c) => c.url.includes("/store/recommendations/also-bought"))!
  expect(call.url).toContain("product_id=prod_1")
  expect(call.url).toContain("limit=12")
})
