jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("../catalog", () => ({
  listCatalog: jest.fn(async () => []),
  listCatalogForApi: jest.fn(async () => []),
  getCatalogMeta: jest.fn(async () => ({
    brandNames: { alpha: "Alpha" },
    categories: [
      {
        id: "cat",
        handle: "flower",
        tiers: [{ slug: "top", name: "Top" }],
        subcategories: [],
      },
    ],
  })),
}))
const degraded: { revalidate?: number }[] = []
jest.mock("next/cache", () => ({
  unstable_cache: (fn: () => unknown, _keys: string[], opts: { revalidate?: number }) => {
    degraded.push(opts)
    return fn
  },
}))
jest.mock("next/server", () => ({ after: jest.fn() }))
// The render's work store: by default Next's page cache holds no copy ("none"); a test may take the store away.
const renderStore: { current?: { incrementalCache: { get: jest.Mock }; page: string } } = {}
jest.mock("next/dist/server/app-render/work-async-storage.external", () => ({
  workAsyncStorage: { getStore: () => renderStore.current },
}))
jest.mock("@lib/revalidation/cloudflare", () => ({ createCloudflarePurge: jest.fn() }))
jest.mock("@lib/revalidation/edge", () => ({ purgeCatalogEdge: jest.fn(async () => false) }))
import { getCatalogMeta, listCatalog, listCatalogForApi } from "../catalog"
import { queryCatalogPage, queryTierView } from "../catalog-query"
import { emptyFilters } from "@lib/util/catalog-filters"

beforeEach(() => {
  jest.clearAllMocks()
  renderStore.current = { incrementalCache: { get: jest.fn(async () => null) }, page: "/[countryCode]/(main)/store/page" }
})
it.each(["all", "category:flower", "brand:alpha"] as const)(
  "keeps static %s pages off the API memo",
  async (scope) => {
    await queryCatalogPage("us", scope, emptyFilters())
    expect(listCatalog).toHaveBeenCalledTimes(1)
    expect(listCatalogForApi).not.toHaveBeenCalled()
  }
)
it.each(["all", "category:flower", "brand:alpha"] as const)(
  "uses the memo only for opted-in %s API reads",
  async (scope) => {
    await queryCatalogPage("us", scope, emptyFilters(), { memo: true })
    expect(listCatalogForApi).toHaveBeenCalledTimes(1)
    expect(listCatalog).not.toHaveBeenCalled()
  }
)
it("keeps tier renders off the API memo", async () => {
  await queryTierView("us", "category:flower")
  expect(listCatalog).toHaveBeenCalledTimes(1)
  expect(listCatalogForApi).not.toHaveBeenCalled()
})


it.each(["flower/pre-rolls", "Flower:pre_rolls", "花 / pre rolls", "a".repeat(180)])(
  "resolves the exact supplied category handle %s through metadata for page and API reads", async (handle) => {
    jest.mocked(getCatalogMeta).mockResolvedValueOnce({
      categories: [{ id: "nested", handle, tiers: [], subcategories: [] }],
    } as unknown as Awaited<ReturnType<typeof getCatalogMeta>>)
    const { scopedCatalog } = await import("../catalog-query")
    expect(await scopedCatalog("us", `category:${handle}`)).toEqual([])
    expect(listCatalog).toHaveBeenCalledWith("us", "nested")
    jest.mocked(getCatalogMeta).mockResolvedValueOnce({
      categories: [{ id: "nested", handle, tiers: [], subcategories: [] }],
    } as unknown as Awaited<ReturnType<typeof getCatalogMeta>>)
    expect(await scopedCatalog("us", `category:${handle}`, { memo: true })).toEqual([])
    expect(listCatalogForApi).toHaveBeenCalledWith("us", "nested")
  }
)
it("does not treat a syntactically valid unknown category as an empty known listing", async () => {
  const { scopedCatalog } = await import("../catalog-query")
  expect(await scopedCatalog("us", "category:unknown/nested")).toBeNull()
  expect(listCatalog).not.toHaveBeenCalled()
  expect(listCatalogForApi).not.toHaveBeenCalled()
})


// Speed lane: a first visit whose listing read failed or timed out answered the branded 503 error page. A listing that
// exists now renders with an "unavailable" listing the browser fills itself, and the stored copy is renewed soon.
describe("queryListingPage", () => {
  beforeEach(() => (degraded.length = 0))
  const noCopy = () => ({ storedCopy: jest.fn(async () => "none" as const), later: () => undefined, purge: jest.fn(async () => undefined) })
  it("answers an unavailable listing (never the error page) when the read fails, and shortens the page's life", async () => {
    const { queryListingPage } = await import("../catalog-query")
    jest.mocked(listCatalog).mockRejectedValueOnce(new Error("The operation was aborted due to timeout"))
    const page = await queryListingPage("us", "category:flower", emptyFilters(), noCopy())
    expect(page?.unavailable).toBe(true)
    expect(page?.items).toEqual([])
    expect(degraded).toEqual([{ revalidate: 15 }])
  })
  it("keeps an unknown category a miss (null), and a readable listing as it is", async () => {
    const { queryListingPage } = await import("../catalog-query")
    expect(await queryListingPage("us", "category:nope", emptyFilters())).toBeNull()
    const page = await queryListingPage("us", "category:flower", emptyFilters())
    expect(page?.unavailable).toBeUndefined()
    expect(degraded).toEqual([])
  })
})


// Review speed-catalog-pages finding 1 and 2: a degraded listing is only for a page Next has no stored copy of, and
// only for an address the catalog knows. A rebuild whose read fails must throw so Next keeps the good page.
describe("queryListingPage when Next holds a copy or the brand is unknown", () => {
  const timeout = () => new Error("The operation was aborted due to timeout")
  const deps = (stored: "none" | "good" | "degraded" | "unknown") => {
    const later: Array<() => Promise<unknown>> = []
    return {
      later,
      deps: {
        storedCopy: jest.fn(async () => stored),
        later: (work: () => Promise<unknown>) => void later.push(work),
        purge: jest.fn(async () => undefined),
      },
    }
  }
  beforeEach(async () => {
    degraded.length = 0
    ;(await import("../listing-recovery")).resetListingRecovery()
  })

  it.each(["good", "degraded", "unknown"] as const)("throws during a rebuild when Next stores a %s copy, so that copy stays", async (stored) => {
    const { queryListingPage } = await import("../catalog-query")
    jest.mocked(listCatalog).mockRejectedValueOnce(timeout())
    const { deps: d } = deps(stored)
    await expect(queryListingPage("us", "category:flower", emptyFilters(), d)).rejects.toThrow("timeout")
    expect(d.storedCopy).toHaveBeenCalledWith("/us/categories/flower")
    expect(degraded).toEqual([])
  })

  it("degrades a first render with no stored copy", async () => {
    const { queryListingPage } = await import("../catalog-query")
    jest.mocked(listCatalog).mockRejectedValueOnce(timeout())
    const page = await queryListingPage("us", "all", emptyFilters(), deps("none").deps)
    expect(page?.unavailable).toBe(true)
    expect(degraded).toEqual([{ revalidate: 15 }])
  })

  it("renders this process's last good listing (marked stale) when Next has no copy, such as after a tag expiry", async () => {
    const { queryListingPage } = await import("../catalog-query")
    const good = await queryListingPage("us", "category:flower", emptyFilters(), deps("none").deps)
    jest.mocked(listCatalog).mockRejectedValueOnce(timeout())
    const page = await queryListingPage("us", "category:flower", emptyFilters(), deps("none").deps)
    expect(page?.stale).toBe(true)
    expect(page?.unavailable).toBeUndefined()
    expect({ ...page, stale: undefined }).toEqual({ ...good, stale: undefined })
    expect(degraded).toEqual([{ revalidate: 15 }])
  })

  it("rethrows for a brand the catalog does not name (no stored 200 for a made-up brand)", async () => {
    const { queryListingPage } = await import("../catalog-query")
    jest.mocked(listCatalog).mockRejectedValueOnce(timeout())
    await expect(queryListingPage("us", "brand:made-up", emptyFilters(), deps("none").deps)).rejects.toThrow("timeout")
    jest.mocked(listCatalog).mockRejectedValueOnce(timeout())
    jest.mocked(getCatalogMeta).mockRejectedValueOnce(timeout())
    await expect(queryListingPage("us", "brand:alpha", emptyFilters(), deps("none").deps)).rejects.toThrow("timeout")
    expect(degraded).toEqual([])
  })

  it("degrades a known brand", async () => {
    const { queryListingPage } = await import("../catalog-query")
    jest.mocked(listCatalog).mockRejectedValueOnce(timeout())
    expect((await queryListingPage("us", "brand:alpha", emptyFilters(), deps("none").deps))?.unavailable).toBe(true)
  })

  it("purges the edge copy after a good render replaced a degraded one, and only then", async () => {
    const { queryListingPage } = await import("../catalog-query")
    const recovered = deps("degraded")
    await queryListingPage("us", "category:flower", emptyFilters(), recovered.deps)
    expect(recovered.later).toHaveLength(1)
    await recovered.later[0]()
    expect(recovered.deps.purge).toHaveBeenCalledWith("category:flower")
    const steady = deps("good")
    await queryListingPage("us", "category:flower", emptyFilters(), steady.deps)
    for (const work of steady.later) await work()
    expect(steady.deps.purge).not.toHaveBeenCalled()
  })

  // Review speed-catalog-pages-fix1 finding 7: the good path never waits on the stored-copy read.
  it("answers a good render without waiting for the stored-copy check", async () => {
    const { queryListingPage } = await import("../catalog-query")
    let release: (v: "degraded") => void = () => undefined
    const later: Array<() => Promise<unknown>> = []
    const d = {
      storedCopy: jest.fn(() => new Promise<"degraded">((resolve) => (release = resolve))),
      later: (work: () => Promise<unknown>) => void later.push(work),
      purge: jest.fn(async () => undefined),
    }
    const page = await queryListingPage("us", "category:flower", emptyFilters(), d)
    expect(page?.unavailable).toBeUndefined()
    expect(d.purge).not.toHaveBeenCalled()
    const done = later[0]()
    release("degraded")
    await done
    expect(d.purge).toHaveBeenCalledWith("category:flower")
  })

  // Finding 1: outside a render the real check cannot tell, so a failed read throws (the uncached error path).
  it("throws with the default check outside a render", async () => {
    const { queryListingPage } = await import("../catalog-query")
    renderStore.current = undefined
    jest.mocked(listCatalog).mockRejectedValueOnce(timeout())
    await expect(queryListingPage("us", "all", emptyFilters())).rejects.toThrow("timeout")
    expect(degraded).toEqual([])
  })

  // Finding 6: a filtered result is never remembered as the page's listing.
  it("remembers only the default view", async () => {
    const { queryListingPage } = await import("../catalog-query")
    await queryListingPage("us", "all", { ...emptyFilters(), inStock: true }, deps("none").deps)
    jest.mocked(listCatalog).mockRejectedValueOnce(timeout())
    const page = await queryListingPage("us", "all", emptyFilters(), deps("none").deps)
    expect(page?.unavailable).toBe(true)
    expect(page?.stale).toBeUndefined()
  })

  it("marks a degraded listing noindex", async () => {
    const { listingRobots } = await import("../catalog-query")
    jest.mocked(listCatalog).mockRejectedValueOnce(timeout())
    expect(await listingRobots("us", "brand:alpha")).toEqual({ noindex: true })
    expect(await listingRobots("us", "category:flower")).toEqual({})
  })

  it("rethrows Next's control flow from the robots read (finding 6)", async () => {
    const { listingRobots } = await import("../catalog-query")
    const control = Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" })
    jest.mocked(listCatalog).mockRejectedValueOnce(control)
    await expect(listingRobots("us", "brand:alpha")).rejects.toBe(control)
    expect(await listingRobots("us", "category:flower")).toEqual({})
  })
})
