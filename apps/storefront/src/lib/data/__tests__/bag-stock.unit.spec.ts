jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() } } }))
jest.mock("../regions", () => ({ getRegion: jest.fn() }))

import { sdk } from "@lib/config"
import { getRegion } from "../regions"
import { variantStockOf } from "../bag-stock"

const fetchMock = sdk.client.fetch as jest.Mock
const regionMock = getRegion as jest.Mock

beforeEach(() => {
  regionMock.mockReset().mockResolvedValue({ id: "reg_test" })
  fetchMock.mockReset().mockImplementation(async (_url, { query }) => ({
    products: query.id.map((id: string) => ({
      id,
      variants: [{ id: `variant_${id}`, manage_inventory: true, allow_backorder: false, inventory_quantity: id === "product_50" ? 0 : 3 }],
    })),
  }))
})

it.each([51, 121])("reads all %s distinct bag products, including zero stock beyond the first chunk", async (count) => {
  const ids = Array.from({ length: count }, (_, i) => `product_${i}`)
  const stock = await variantStockOf("us", [...ids, ids[0]])
  expect(Object.keys(stock)).toHaveLength(count)
  expect(stock.variant_product_50).toBe(0)
  expect(stock[`variant_${ids[count - 1]}`]).toBe(count === 51 ? 0 : 3)
  expect(fetchMock.mock.calls.flatMap(([, options]) => options.query.id)).toEqual(ids)
  for (const [url, options] of fetchMock.mock.calls) {
    expect(url).toBe("/store/products")
    expect(options.cache).toBe("no-store")
    expect(options.query.region_id).toBe("reg_test")
    expect(options.query.limit).toBe(options.query.id.length)
    expect(options.query.limit).toBeLessThanOrEqual(50)
  }
})

it("preserves untracked, backorder and missing-quantity stock semantics", async () => {
  fetchMock.mockResolvedValue({ products: [{ variants: [
    { id: "untracked", manage_inventory: false, inventory_quantity: 0 },
    { id: "backorder", manage_inventory: true, allow_backorder: true, inventory_quantity: -1 },
    { id: "missing", manage_inventory: true },
  ] }] })
  expect(await variantStockOf("us", ["product_1"])).toEqual({ untracked: null, backorder: null, missing: 0 })
})

it("does not return a partial stock map when a later chunk fails", async () => {
  fetchMock.mockResolvedValueOnce({ products: [] }).mockRejectedValueOnce(new Error("Unavailable"))
  await expect(variantStockOf("us", Array.from({ length: 51 }, (_, i) => `product_${i}`))).rejects.toThrow("Unavailable")
})

it("skips empty bags and unknown regions", async () => {
  expect(await variantStockOf("us", [])).toEqual({})
  expect(regionMock).not.toHaveBeenCalled()
  regionMock.mockResolvedValue(null)
  expect(await variantStockOf("xx", ["product_1"])).toEqual({})
  expect(fetchMock).not.toHaveBeenCalled()
})
