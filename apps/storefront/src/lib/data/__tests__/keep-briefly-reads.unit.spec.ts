jest.mock("server-only", () => ({}), { virtual: true })
const fetchMock = jest.fn()
jest.mock("@lib/config", () => ({ sdk: { client: { fetch: (...args: unknown[]) => fetchMock(...args) } } }))
const kept: Array<{ revalidate?: number }> = []
jest.mock("next/cache", () => ({
  unstable_cache: (fn: () => unknown, _keys: string[], opts: { revalidate?: number }) => {
    kept.push(opts)
    return fn
  },
}))
import { listDeals } from "../deals-public"
import { getProductReviews, listTestimonials } from "../reviews"

// Review speed-catalog-pages-fix1 sweep: a read whose failure a static page turns into "nothing to show" keeps that
// render 15 s instead of the page's 5 minutes, so the missing part comes back as soon as the backend answers.
beforeEach(() => {
  kept.length = 0
  fetchMock.mockReset()
})

it.each([
  ["reviews", () => getProductReviews("prod_1")],
  ["testimonials", () => listTestimonials()],
  ["deals", () => listDeals()],
])("keeps a render without %s only briefly", async (_name, read) => {
  fetchMock.mockRejectedValueOnce(new Error("timeout"))
  await read()
  expect(kept).toEqual([{ revalidate: 15 }])
})

it("keeps a successful read's render its normal lifetime, and a strict deals read still throws", async () => {
  fetchMock.mockResolvedValueOnce({ deals: [] })
  await listDeals()
  expect(kept).toEqual([])
  fetchMock.mockRejectedValueOnce(new Error("timeout"))
  await expect(listDeals({ strict: true })).rejects.toThrow("timeout")
  expect(kept).toEqual([])
})
