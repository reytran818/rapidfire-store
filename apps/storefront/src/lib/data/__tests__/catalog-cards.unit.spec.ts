jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() } } }))
jest.mock("../regions", () => ({
  getRegion: jest.fn(async () => ({ id: "reg_test", currency_code: "usd" })),
}))
import { sdk } from "@lib/config"
import { listCatalog } from "../catalog"

const fetchMock = sdk.client.fetch as jest.Mock
const card = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  handle: id,
  title: `Product ${id}`,
  thumbnail: null,
  created_at: "2026-11-01T00:00:00.000Z",
  metadata: { unit: "g" },
  categories: [{ id: "pcat_flower", handle: "flower", name: "Flower" }],
  strain_profile: { tier: "top", brands: ["alpha"], strain_type: "indica" },
  variants: [
    {
      id: `${id}_v`,
      title: "3.5g",
      manage_inventory: true,
      allow_backorder: false,
      inventory_quantity: 3,
      calculated_price: { calculated_amount: 40, original_amount: 50 },
    },
  ],
  ...over,
})

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    if (url === "/store/product-categories")
      return {
        product_categories: [
          {
            id: "pcat_flower",
            name: "Flower",
            handle: "flower",
            parent_category_id: null,
            metadata: { tiers: [{ slug: "top", name: "Top Shelf" }], brands: [{ slug: "alpha", name: "Alpha" }] },
          },
        ],
      }
    if (url === "/store/catalog-cards") return { products: [card("a"), card("b")], count: 2, offset: 0 }
    throw new Error(`Unexpected read ${url}`)
  })
})

it("reads a small listing in ONE lean request, never the /store/products crawl", async () => {
  const items = await listCatalog("us", "pcat_flower")
  const reads = fetchMock.mock.calls.filter(([url]) => url !== "/store/product-categories" && url !== "/store/shop-info")
  expect(reads).toHaveLength(1)
  expect(reads[0][0]).toBe("/store/catalog-cards")
  expect(reads[0][1].query).toEqual({ region_id: "reg_test", category_id: "pcat_flower", offset: 0, limit: 150 })
  expect(reads[0][1].cache).toBe("force-cache")
  // The same tags the paged category crawl carried, so on-demand revalidation reaches it exactly as before.
  expect(reads[0][1].next.tags).toEqual(["catalog:all", "category:pcat_flower"])
  expect(items.map((i) => i.id).sort()).toEqual(["a", "b"])
})

it("builds the same card facts as the store product read (tier label from the category metadata, price, stock)", async () => {
  const [item] = await listCatalog("us")
  expect(fetchMock.mock.calls.find(([url]) => url === "/store/catalog-cards")?.[1].query).toEqual({ region_id: "reg_test", offset: 0, limit: 150 })
  expect(item.category).toEqual({ handle: "flower", name: "Flower" })
  expect(item.tier).toBe("top")
  expect(item.tierLabel).toBe("Top Shelf")
  expect(item.brand).toBe("Alpha")
  expect(item.variants[0]).toMatchObject({ price: 40, originalPrice: 50, stock: 3, purchasable: true, label: expect.any(String) })
  expect(item.soldOut).toBe(false)
  expect(item.onSale).toBe(true)
})

it("reads a large listing in pages of 150, the rest at once after the first, without duplicates", async () => {
  const ids = Array.from({ length: 460 }, (_, i) => `p${String(i).padStart(3, "0")}`)
  fetchMock.mockImplementation(async (url: string, opts: { query: { offset: number; limit: number } }) => {
    if (url === "/store/product-categories") return { product_categories: [] }
    const { offset, limit } = opts.query
    // A product published between reads shifts the pages by one: the duplicate it causes is dropped.
    const start = offset === 0 ? 0 : offset - 1
    return { products: ids.slice(start, offset + limit).map((id) => card(id)), count: ids.length, offset }
  })
  const items = await listCatalog("us")
  const offsets = fetchMock.mock.calls.filter(([url]) => url === "/store/catalog-cards").map(([, o]) => o.query.offset)
  expect(offsets).toEqual([0, 150, 300, 450])
  expect(items).toHaveLength(460)
  expect(new Set(items.map((i) => i.id)).size).toBe(460)
})
