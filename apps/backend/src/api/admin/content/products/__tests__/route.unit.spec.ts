import { GET } from "../route"
import { GET as GET_ONE } from "../[product_id]/route"
import { loadContentFeed } from "../../../../../lib/content-feed/load"

jest.mock("../../../../../lib/content-feed/load", () => ({ loadContentFeed: jest.fn() }))

describe("GET /admin/content/products", () => {
  beforeEach(() => (loadContentFeed as jest.Mock).mockReset().mockResolvedValue({ count: 0, offset: 0, limit: 50, items: [] }))

  it("pages with safe defaults and passes the handle filter", async () => {
    const json = jest.fn()
    await GET({ query: { handle: "blue-dream", limit: "20", offset: "40" }, scope: {} } as never, { json } as never)
    expect(loadContentFeed).toHaveBeenCalledWith({}, { handle: "blue-dream", offset: 40, limit: 20 })
    expect(json).toHaveBeenCalledTimes(1)
  })

  it("refuses an oversized page or a negative offset", async () => {
    await expect(GET({ query: { limit: "1000" }, scope: {} } as never, { json: jest.fn() } as never)).rejects.toThrow()
    await expect(GET({ query: { offset: "-1" }, scope: {} } as never, { json: jest.fn() } as never)).rejects.toThrow()
  })

  it("answers 404 for a product that is not published", async () => {
    await expect(GET_ONE({ params: { product_id: "prod_x" }, scope: {} } as never, { json: jest.fn() } as never)).rejects.toThrow("not found")
  })

  it("accepts the maximum page of 100 and refuses 101, 0 and a non-numeric limit", async () => {
    await GET({ query: { limit: "100" }, scope: {} } as never, { json: jest.fn() } as never)
    expect(loadContentFeed).toHaveBeenLastCalledWith({}, { handle: undefined, offset: 0, limit: 100 })
    for (const limit of ["101", "0", "abc"]) {
      await expect(GET({ query: { limit }, scope: {} } as never, { json: jest.fn() } as never)).rejects.toThrow()
    }
  })

  it("refuses an empty or oversized handle", async () => {
    await expect(GET({ query: { handle: "   " }, scope: {} } as never, { json: jest.fn() } as never)).rejects.toThrow()
    await expect(GET({ query: { handle: "x".repeat(201) }, scope: {} } as never, { json: jest.fn() } as never)).rejects.toThrow()
  })

  it("returns one published product by id, asking for a single row", async () => {
    ;(loadContentFeed as jest.Mock).mockResolvedValue({ count: 1, offset: 0, limit: 1, items: [{ product_id: "prod_x" }] })
    const json = jest.fn()
    await GET_ONE({ params: { product_id: "prod_x" }, scope: {} } as never, { json } as never)
    expect(loadContentFeed).toHaveBeenLastCalledWith({}, { productId: "prod_x", offset: 0, limit: 1 })
    expect(json).toHaveBeenCalledWith({ product: { product_id: "prod_x" } })
  })
})
