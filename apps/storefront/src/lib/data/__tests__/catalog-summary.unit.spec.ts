jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() } } }))
jest.mock("../regions", () => ({
  getRegion: jest.fn(async () => ({ id: "reg_test", currency_code: "usd" })),
}))
import { sdk } from "@lib/config"
import {
  getCatalogSummary,
  listCategoriesWithCounts,
  listHomeCatalog,
} from "../catalog"
import { listBrands } from "../brands"

const fetchMock = sdk.client.fetch as jest.Mock
const summary = {
  categories: [{ handle: "flower", count: 1234, available: 1200 }],
  brands: [{ slug: "alpha", count: 987, available: 900 }],
  feelings: [{ value: "relaxed", count: 456, ai: false }],
  rails: [
    { key: "sale", count: 800, ids: ["selected"] },
    { key: "category:flower", count: 1234, ids: ["selected"] },
  ],
}
beforeEach(() => {
  fetchMock
    .mockReset()
    .mockImplementation(
      async (url: string, opts: { query: { id?: string[] } }) => {
        if (url === "/store/product-categories")
          return {
            product_categories: [
              {
                id: "cat",
                name: "Flower",
                handle: "flower",
                parent_category_id: null,
                metadata: { brands: [{ slug: "alpha", name: "Alpha" }] },
              },
            ],
          }
        if (url === "/store/catalog-summary") return summary
        if (url === "/store/products" && opts.query.id)
          return {
            products: opts.query.id.map((id) => ({
              id,
              title: "Selected",
              handle: id,
              created_at: "2026-01-01",
              variants: [],
            })),
          }
        throw new Error("A full catalog read is forbidden on summary surfaces")
      }
    )
})
it("loads exact brand and category counts without a full catalog read", async () => {
  expect((await listBrands("us"))[0]).toEqual({
    slug: "alpha",
    name: "Alpha",
    count: 987,
  })
  expect((await listCategoriesWithCounts("us"))[0].count).toBe(1234)
  expect(fetchMock.mock.calls.some(([url]) => url === "/store/products")).toBe(
    false
  )
})
it("hydrates only the deduplicated bounded rail ids and keeps the catalog tags", async () => {
  const home = await listHomeCatalog("us")
  expect(home.items.map((i) => i.id)).toEqual(["selected"])
  expect(home.summary.rails[0].count).toBe(800)
  const reads = fetchMock.mock.calls.filter(
    ([url]) => url === "/store/products"
  )
  expect(reads).toHaveLength(1)
  expect(reads[0][1].query.id).toEqual(["selected"])
  expect(reads[0][1].next.tags).toEqual(
    expect.arrayContaining(["catalog:all", "catalog:list", "home"])
  )
})
it("keeps aggregate reads tagged and scoped to the requested region", async () => {
  await getCatalogSummary("us")
  const call = fetchMock.mock.calls.find(
    ([url]) => url === "/store/catalog-summary"
  )!
  expect(call[1].query).toMatchObject({
    region_id: "reg_test",
    window_days: 30,
  })
  expect(call[1].cache).toBe("force-cache")
  expect(call[1].next.tags).toEqual(
    expect.arrayContaining(["catalog:all", "catalog:list"])
  )
})

it("hydrates the entire rail union across multiple bounded product reads", async () => {
  const ids = Array.from({ length: 201 }, (_, i) => `selected_${i}`)
  const rails = Array.from({ length: Math.ceil(ids.length / 16) }, (_, i) => ({
    key: `category:category_${i}`, count: 201, ids: ids.slice(i * 16, (i + 1) * 16),
  }))
  const original = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (url, options) => url === "/store/catalog-summary"
    ? { ...summary, rails: [
      ...rails,
      { key: "category:flower", count: 201, ids: [ids[0], ids[200]] },
    ] }
    : original(url, options))
  const home = await listHomeCatalog("us")
  expect(home.items.map((item) => item.id)).toEqual(ids)
  const reads = fetchMock.mock.calls.filter(([url]) => url === "/store/products")
  expect(reads.map(([, options]) => options.query.id.length)).toEqual([100, 100, 1])
  expect(reads.flatMap(([, options]) => options.query.id)).toEqual(ids)
  for (const [, options] of reads) {
    expect(options.query.region_id).toBe("reg_test")
    expect(options.cache).toBe("force-cache")
    expect(options.next.tags).toEqual(expect.arrayContaining(["catalog:all", "catalog:list", "home"]))
  }
})
