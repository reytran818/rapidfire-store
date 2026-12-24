/** @jest-environment node */
import { NextRequest } from "next/server"

// QA walk finding 5: a backend timeout used to become a 404 cacheable for 10 s, so a slow backend showed a published
// product as "not found". A failed read is 503 and never stored; only a genuine miss is 404.
const getProductDetail = jest.fn()
jest.mock("@lib/data/product-detail", () => ({ getProductDetail: (...a: unknown[]) => getProductDetail(...a) }))

import { GET } from "../route"

const call = (handle = "peach-rings") =>
  GET(new NextRequest(`http://localhost/api/product-detail/${handle}?cc=us`), { params: Promise.resolve({ handle }) })

beforeEach(() => jest.clearAllMocks())

it("answers a found product with 200 and the short public cache", async () => {
  getProductDetail.mockResolvedValue({ id: "prod_1", title: "Peach Rings" })
  const res = await call()
  expect(res.status).toBe(200)
  expect(res.headers.get("cache-control")).toBe("public, max-age=0, s-maxage=30, must-revalidate")
})

it("keeps a genuine miss a 404", async () => {
  getProductDetail.mockResolvedValue(null)
  const res = await call()
  expect(res.status).toBe(404)
  expect((await res.json()).product).toBeNull()
})

it("answers a failed or timed-out backend read with an uncached 503, never a 404", async () => {
  getProductDetail.mockRejectedValue(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }))
  const res = await call()
  expect(res.status).toBe(503)
  expect(res.headers.get("cache-control")).toBe("private, no-cache, no-store, max-age=0, must-revalidate")
  expect(res.headers.get("retry-after")).toBe("5")
  expect(await res.json()).toEqual({ product: null, unavailable: true })
})
