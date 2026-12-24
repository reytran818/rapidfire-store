jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/data/also-bought-server", () => ({ getAlsoBoughtForPage: jest.fn() }))
jest.mock("@lib/data/catalog", () => ({ listCatalogSlice: jest.fn() }))
import { getAlsoBoughtForPage } from "@lib/data/also-bought-server"
import { listCatalogSlice } from "@lib/data/catalog"
import AlsoBoughtSection from "@modules/personal/also-bought-section"
import RelatedProducts from "@modules/products/components/related-products"
const kept: Array<{ revalidate?: number }> = []
jest.mock("next/cache", () => ({
  unstable_cache: (fn: () => unknown, _keys: string[], opts: { revalidate?: number }) => {
    kept.push(opts)
    return fn
  },
}))
import { RAIL_BUDGET_MS, withinRailBudget } from "../rail-budget"

// Speed lane: a first (uncached) product page render is answered only once the WHOLE page has rendered, rails
// included (measured: first byte = last byte on a cache MISS). A slow rail read therefore held the photo, price and
// Add to cart. Each rail now gets a short budget and renders empty when it runs out; its read still finishes in the
// background and fills the data cache for the next render.
beforeEach(() => {
  kept.length = 0
  jest.useFakeTimers()
})
afterEach(() => jest.useRealTimers())

const never = <T,>() => new Promise<T>(() => {})

it("gives up on a slow read after the rail budget and answers the fallback", async () => {
  const out = withinRailBudget(never<string[]>(), [])
  jest.advanceTimersByTime(RAIL_BUDGET_MS - 1)
  let settled = false
  out.then(() => (settled = true))
  await Promise.resolve()
  expect(settled).toBe(false)
  jest.advanceTimersByTime(1)
  await expect(out).resolves.toEqual([])
})

it("answers a read that arrives within the budget, and the fallback for a failed one", async () => {
  await expect(withinRailBudget(Promise.resolve(["a"]), [])).resolves.toEqual(["a"])
  await expect(withinRailBudget(Promise.reject(new Error("down")), ["fallback"])).resolves.toEqual(["fallback"])
  expect(RAIL_BUDGET_MS).toBeLessThanOrEqual(1500)
})

it("renders the also-bought and related rails empty instead of holding the product page", async () => {
  jest.mocked(getAlsoBoughtForPage).mockReturnValue(never())
  jest.mocked(listCatalogSlice).mockReturnValue(never())
  const also = AlsoBoughtSection({ productId: "prod_1" })
  const related = RelatedProducts({ product: { id: "prod_1" } as never, countryCode: "us", strain: null, brandSlug: null })
  jest.advanceTimersByTime(RAIL_BUDGET_MS)
  expect((await also).props.cards).toEqual([])
  expect((await related).props.items).toEqual([])
})

// Review speed-catalog-pages finding 5: a render whose rail gave up is kept 15 s, not the page's 5 minutes.
it("keeps a render whose rail gave up only briefly, and a full render its normal lifetime", async () => {
  const slow = withinRailBudget(never<string[]>(), [])
  await jest.advanceTimersByTimeAsync(RAIL_BUDGET_MS)
  await slow
  expect(kept).toEqual([{ revalidate: 15 }])
  await withinRailBudget(Promise.reject(new Error("down")), [])
  expect(kept).toHaveLength(2)
  kept.length = 0
  await withinRailBudget(Promise.resolve(["a"]), [])
  expect(kept).toEqual([])
})

// Review speed-catalog-pages-fix1 finding 5: the product page's also-bought rail asks the read to fail loudly, so a
// failed (not slow) read is a give-up too and the empty rail is kept 15 s, not 5 minutes.
it("asks the also-bought read to reject on failure, and keeps that render briefly", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => undefined)
  const { resetKeepBriefly } = await import("../keep-briefly")
  resetKeepBriefly()
  jest.mocked(getAlsoBoughtForPage).mockRejectedValueOnce(new Error("also-bought answered 502"))
  const also = await AlsoBoughtSection({ productId: "prod_1" })
  expect(getAlsoBoughtForPage).toHaveBeenLastCalledWith("prod_1", 12, { failLoudly: true })
  expect(also.props.cards).toEqual([])
  expect(kept).toEqual([{ revalidate: 15 }])
})
