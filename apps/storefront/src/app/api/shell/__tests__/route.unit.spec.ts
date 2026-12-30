/** @jest-environment node */
import { NextRequest } from "next/server"

const jar = new Map<string, string>()
const set = jest.fn((name: string, value: string) => void jar.set(name, value))
jest.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (jar.has(n) ? { value: jar.get(n) } : undefined), set }),
}))
const retrieveCart = jest.fn()
const listCartOptions = jest.fn()
const retrieveCustomer = jest.fn()
const variantStockOf = jest.fn()
const getAuthHeaders = jest.fn()
jest.mock("@lib/data/cart", () => ({ readCartOrMissing: () => retrieveCart(), listCartOptions: () => listCartOptions() }))
jest.mock("@lib/data/customer", () => ({ retrieveCustomer: () => retrieveCustomer() }))
jest.mock("@lib/data/bag-stock", () => ({ variantStockOf: (cc: string, ids: string[]) => variantStockOf(cc, ids) }))
jest.mock("@lib/data/cookies", () => ({ getAuthHeaders: () => getAuthHeaders() }))

import { GET } from "../route"

const call = (query = "") => GET(new NextRequest(`http://localhost/api/shell${query}`))

beforeEach(() => {
  jar.clear()
  jest.clearAllMocks()
  getAuthHeaders.mockResolvedValue({})
})

describe("GET /api/shell", () => {
  it("answers a browser with no sign-in and no bag without touching the backend, and never caches", async () => {
    const res = await call()
    expect(res.headers.get("cache-control")).toBe("private, no-store")
    expect(res.headers.get("vary")).toBe("Cookie")
    expect(await res.json()).toMatchObject({ signedIn: false, cart: null, shippingOptions: [], stock: {} })
    expect(retrieveCart).not.toHaveBeenCalled()
    expect(retrieveCustomer).not.toHaveBeenCalled()
    expect(variantStockOf).not.toHaveBeenCalled()
  })

  it("sets the cart cache id cookie once (the middleware no longer does, so catalog pages carry no Set-Cookie)", async () => {
    await call()
    expect(set).toHaveBeenCalledWith("_medusa_cache_id", expect.any(String), expect.objectContaining({ maxAge: 86400 }))
    set.mockClear()
    jar.set("_medusa_cache_id", "existing")
    await call()
    expect(set).not.toHaveBeenCalled()
  })

  it("returns the bag, the shipping options and the stock of the bag's variants only", async () => {
    jar.set("_medusa_cart_id", "cart_1")
    retrieveCart.mockResolvedValue({ id: "cart_1", customer_id: null, items: [{ variant_id: "v1", product_id: "prod_1" }] })
    listCartOptions.mockResolvedValue({ shipping_options: [{ id: "so_1" }] })
    variantStockOf.mockResolvedValue({ v1: 4, v2: 9 })
    const body = await (await call("?cc=us")).json()
    expect(body.cart.id).toBe("cart_1")
    expect(body.shippingOptions).toEqual([{ id: "so_1" }])
    expect(body.stock).toEqual({ v1: 4 })
    expect(body.signedIn).toBe(false)
    expect(variantStockOf).toHaveBeenCalledWith("us", ["prod_1"])
  })

  it("reports a signed-in customer and whether the bag already belongs to them", async () => {
    jar.set("_medusa_cart_id", "cart_1")
    getAuthHeaders.mockResolvedValue({ authorization: "Bearer t" })
    retrieveCustomer.mockResolvedValue({ id: "cus_1" })
    retrieveCart.mockResolvedValue({ id: "cart_1", customer_id: "cus_1", items: [] })
    listCartOptions.mockResolvedValue({ shipping_options: [] })
    variantStockOf.mockResolvedValue({})
    const body = await (await call()).json()
    expect(body).toMatchObject({ signedIn: true, customerHasCart: true })
    expect(JSON.stringify(body)).not.toContain("Bearer")
  })

  it("counts a cart that is an order already as none", async () => {
    jar.set("_medusa_cart_id", "cart_1")
    retrieveCart.mockResolvedValue({ id: "cart_1", customer_id: "cus_1", completed_at: "2026-12-26T01:00:00.000Z", items: [{ variant_id: "v1", product_id: "prod_1" }] })
    expect(await (await call()).json()).toEqual({ signedIn: false, cart: null, shippingOptions: [], stock: {}, customerHasCart: false, friendReceipt: false })
    expect(listCartOptions).not.toHaveBeenCalled()
    expect(variantStockOf).not.toHaveBeenCalled()
  })

  it("rejects a malformed country and answers 503 (not a stack) when the backend fails", async () => {
    jar.set("_medusa_cart_id", "cart_1")
    expect((await call("?cc=../x")).status).toBe(400)
    retrieveCart.mockRejectedValue(new Error("boom"))
    const res = await call("?cc=us")
    expect(res.status).toBe(503)
    expect(res.headers.get("cache-control")).toBe("private, no-store")
    expect(await res.json()).toEqual({ error: "Unavailable" })
  })
})

it("returns only invitation presence even for an empty guest shell", async () => {
  jar.set("_rf_friend", "a".repeat(64))
  const response = await call()
  expect(response.headers.get("cache-control")).toBe("private, no-store")
  const body = await response.json()
  expect(body.friendReceipt).toBe(true)
  expect(JSON.stringify(body)).not.toContain("a".repeat(64))
  expect(retrieveCustomer).not.toHaveBeenCalled()
})
