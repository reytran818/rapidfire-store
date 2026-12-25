jest.mock("server-only", () => ({}), { virtual: true })
const PAGE = "/[countryCode]/(main)/store/page"
const store: { incrementalCache?: { get: jest.Mock }; page?: unknown } = {}
let noStore = false
jest.mock("next/dist/server/app-render/work-async-storage.external", () => ({
  workAsyncStorage: { getStore: () => (noStore ? undefined : store) },
}))
import {
  lastGoodListing,
  LAST_GOOD_MAX_AGE_MS,
  LAST_GOOD_MAX_ENTRIES,
  listingPath,
  listingPattern,
  noteCatalogChange,
  pageCacheKey,
  rememberGoodListing,
  resetListingRecovery,
  storedPageCopy,
} from "../listing-recovery"
import { unavailablePage } from "@lib/util/catalog-page"

beforeEach(() => {
  resetListingRecovery()
  delete store.incrementalCache
  store.page = PAGE
  noStore = false
})

it("names the page address Next stores each listing under", () => {
  expect(listingPath("us", "all")).toBe("/us/store")
  expect(listingPath("us", "category:flower/pre-rolls")).toBe("/us/categories/flower/pre-rolls")
  expect(listingPath("us", "brand:devour")).toBe("/us/brands/devour")
  expect(listingPattern("brand:devour")).toBe("/[countryCode]/brands/devour")
})

it("reads Next's page cache: none, a good copy, or a degraded copy", async () => {
  const get = jest.fn()
  store.incrementalCache = { get }
  get.mockResolvedValueOnce(null)
  expect(await storedPageCopy("/us/store")).toBe("none")
  get.mockResolvedValueOnce({ value: { kind: "APP_PAGE", html: "<div data-testid=\"catalog-browser\">" } })
  expect(await storedPageCopy("/us/store")).toBe("good")
  get.mockResolvedValueOnce({ value: { kind: "APP_PAGE", html: "<div data-listing-state=\"unavailable\">" } })
  expect(await storedPageCopy("/us/store")).toBe("degraded")
  expect(get).toHaveBeenCalledWith("/us/store", {
    kind: "APP_PAGE",
    route: { kind: "APP_PAGE", sourceRoute: PAGE },
    isRoutePPREnabled: false,
    isFallback: false,
  })
})

// Review speed-catalog-pages-fix1 finding 1: anything the check cannot read is "unknown", never "none", so a failed
// rebuild throws and Next keeps the stored page instead of storing a degraded one over it.
it.each<[string, () => void]>([
  ["outside a render (no store)", () => { delete (store as { incrementalCache?: unknown }).incrementalCache; noStore = true }],
  ["no incremental cache on the store", () => { delete store.incrementalCache }],
  ["a cache with no get", () => { store.incrementalCache = {} as never }],
  ["a render that does not name its page", () => { store.incrementalCache = { get: jest.fn().mockResolvedValue(null) }; delete store.page }],
  ["get throws", () => { store.incrementalCache = { get: jest.fn().mockRejectedValue(new Error("disk")) } }],
  ["get throws synchronously", () => { store.incrementalCache = { get: jest.fn(() => { throw new Error("sync") }) } }],
  ["a value of another kind", () => { store.incrementalCache = { get: jest.fn().mockResolvedValue({ value: { kind: "PAGES", html: "x" } }) } }],
  ["a value with no html string", () => { store.incrementalCache = { get: jest.fn().mockResolvedValue({ value: { kind: "APP_PAGE", html: { chunks: [] } } }) } }],
  ["an entry with no value (a stored not found)", () => { store.incrementalCache = { get: jest.fn().mockResolvedValue({ value: null }) } }],
  ["an entry that is not an object", () => { store.incrementalCache = { get: jest.fn().mockResolvedValue("x") } }],
  ["Next in minimal mode (a platform cache)", () => { store.incrementalCache = { get: jest.fn().mockResolvedValue(null), minimalMode: true } as never }],
  ["a custom cache handler", () => { store.incrementalCache = { get: jest.fn().mockResolvedValue(null), hasCustomCacheHandler: true } as never }],
  ["development (Next stores no pages)", () => { store.incrementalCache = { get: jest.fn().mockResolvedValue(null), dev: true } as never }],
])("answers unknown for %s", async (_name, arrange) => {
  arrange()
  expect(await storedPageCopy("/us/store")).toBe("unknown")
})

it("asks for the key Next stores the page under: decoded segments, delimiters escaped", async () => {
  expect(pageCacheKey("/us/categories/a b/c:d\u00fc")).toBe("/us/categories/a b/c:d\u00fc")
  expect(pageCacheKey("/us/categories/what?#")).toBe("/us/categories/what%3F%23")
  expect(pageCacheKey("/us/store/")).toBe("/us/store")
  const get = jest.fn().mockResolvedValue(null)
  store.incrementalCache = { get }
  await storedPageCopy(listingPath("us", "category:a b/c:\u00fc"))
  expect(get.mock.calls[0][0]).toBe("/us/categories/a b/c:\u00fc")
})

it("keeps a last good listing for a bounded time and a bounded number of addresses", () => {
  const page = { ...unavailablePage(), unavailable: undefined, total: 3 }
  rememberGoodListing("/us/store", page, 0)
  expect(lastGoodListing("/us/store", LAST_GOOD_MAX_AGE_MS)).toEqual({ ...page, stale: true })
  expect(lastGoodListing("/us/store", LAST_GOOD_MAX_AGE_MS + 1)).toBeNull()
  for (let i = 0; i <= LAST_GOOD_MAX_ENTRIES; i++) rememberGoodListing(`/us/brands/b${i}`, page, 0)
  expect(lastGoodListing("/us/brands/b0", 1)).toBeNull()
  expect(lastGoodListing(`/us/brands/b${LAST_GOOD_MAX_ENTRIES}`, 1)).not.toBeNull()
})

// Review speed-catalog-pages-fix1 finding 2: the remembered listing never shows a price from before a catalog change.
it("never stands in for a failed read after a catalog change, and never past two minutes", () => {
  expect(LAST_GOOD_MAX_AGE_MS).toBeLessThanOrEqual(2 * 60_000)
  const onSale = { ...unavailablePage(), unavailable: undefined, total: 1, items: [{ id: "p1", price: 8, originalPrice: 10 }] as never }
  rememberGoodListing("/us/store", onSale, 1_000)
  expect(lastGoodListing("/us/store", 2_000)?.stale).toBe(true)
  // The sale ends: the backend tells /api/revalidate, which notes the change before it expires the tags.
  noteCatalogChange(3_000)
  expect(lastGoodListing("/us/store", 4_000)).toBeNull()
  // A listing read after the change may stand in again.
  rememberGoodListing("/us/store", { ...onSale, items: [] }, 5_000)
  expect(lastGoodListing("/us/store", 6_000)?.items).toEqual([])
  expect(lastGoodListing("/us/store", 5_000 + LAST_GOOD_MAX_AGE_MS + 1)).toBeNull()
})
