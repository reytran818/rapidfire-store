jest.mock("next/cache", () => ({ revalidateTag: jest.fn(), revalidatePath: jest.fn() }))
jest.mock("@lib/util/backend-url", () => ({ getRuntimeBackendUrl: () => "https://example.com" }))
jest.mock("../../../../../backend/src/lib/catalog-summary/availability", () => ({
  getWholeLineAvailability: jest.fn(),
}))
import { revalidateTag } from "next/cache"
import { POST } from "../../../app/api/revalidate/route"
import { getAlsoBought, getBuyAgain, getForYou, getRecentlyViewedCards, type RecommendationCard, type BuyAgain } from "../../data/recommendations"

// Load backend fixtures at test runtime; storefront types cover the HTTP response contract.
const { getWholeLineAvailability } = jest.requireMock("../../../../../backend/src/lib/catalog-summary/availability") as {
  getWholeLineAvailability: jest.Mock<Promise<Record<string, { availability: number | null }>>, [unknown, { variant_ids: string[]; sales_channel_id: string }]>
}
const { alsoBought, buyAgain, forYou, recentlyViewed } = jest.requireActual("../../../../../backend/src/lib/recommendations/service") as {
  alsoBought(scope: unknown, id: string, limit: number): Promise<{ items: RecommendationCard[] }>
  buyAgain(scope: unknown, customer: string, limit: number): Promise<BuyAgain>
  forYou(scope: unknown, options: { customerId: string | null; viewedIds: string[]; limit: number }): Promise<{ items: RecommendationCard[] }>
  recentlyViewed(scope: unknown, ids: string[]): Promise<{ items: RecommendationCard[] }>
}
const { primeSnapshotMemory, resetSnapshotMemory } = jest.requireActual("../../../../../backend/src/lib/recommendations/snapshot-store")
const { row, snapshotOf, order } = jest.requireActual("../../../../../backend/src/lib/recommendations/__tests__/fixtures")

it.each(["buy-again", "for-you", "recently-viewed", "restocked-also-bought"])("refreshes warmed %s after successful revalidation and hides unverified prices", async (rail) => {
  const originalFetch = global.fetch
  const originalSecret = process.env.REVALIDATE_SECRET
  try {
    resetSnapshotMemory()
    const restocked = rail === "restocked-also-bought"
    primeSnapshotMemory(snapshotOf([row("SRC"), row("AAA")], [], restocked ? ["AAA_v1"] : []), Date.now())
    let price = 40
    let stock = restocked ? 0 : 10
    let failed = false
    let cached: { items: RecommendationCard[] } | undefined
    const scope = { resolve: () => ({ graph: async ({ entity, filters }: { entity: string; filters: { id: string[] } }) => {
      if (entity === "order") return { data: [order("one", { lines: ["AAA"] })] }
      if (failed) throw new Error("lookup unavailable")
      return { data: filters.id.map((id) => entity === "product" ? { id, handle: id.toLowerCase(), title: id, status: "published", sales_channels: [{ id: "sc_1" }], variants: [{ id: `${id}_v1` }] }
        : { id, manage_inventory: true, calculated_price: { calculated_amount: price } }) }
    } }) as never }
    jest.mocked(getWholeLineAvailability).mockImplementation(async (_query, { variant_ids }) => Object.fromEntries(
      variant_ids.map((id) => [id, { availability: stock }])
    ) as never)
    global.fetch = jest.fn(async (_url, options) => {
      if (restocked) {
        cached ??= await alsoBought(scope, "SRC", 1)
        return Response.json(cached)
      }
      expect(options?.cache).toBe("no-store")
      const response = rail === "buy-again" ? await buyAgain(scope, "cus_test", 1)
        : rail === "for-you" ? await forYou(scope, { customerId: null, viewedIds: ["SRC"], limit: 1 })
          : await recentlyViewed(scope, ["AAA"])
      return Response.json(response)
    })
    jest.mocked(revalidateTag).mockImplementation((tag) => { if (tag === "recommendations") cached = undefined })
    const read = async () => rail === "buy-again" ? (await getBuyAgain({ authorization: "Bearer test" })).items
      : rail === "for-you" ? (await getForYou({ viewed: ["SRC"] })).items
        : rail === "recently-viewed" ? getRecentlyViewedCards(["AAA"]) : getAlsoBought("SRC")
    const warm = await read()
    if (restocked) expect(warm).toEqual([])
    else expect(warm[0].from_price).toBe(40)
    price = 27
    stock = 10
    process.env.REVALIDATE_SECRET = "test-secret-with-at-least-thirty-two-characters"
    const response = await POST(new Request("https://example.com/api/revalidate", {
      method: "POST", headers: { "x-revalidate-secret": process.env.REVALIDATE_SECRET },
      body: JSON.stringify({ products: [{ id: "AAA", handle: "aaa" }] }),
    }))
    expect(response.status).toBe(200)
    expect(await read()).toEqual([expect.objectContaining({ id: "AAA", from_price: 27, in_stock: true })])
    failed = true
    cached = undefined
    expect(await read()).toEqual([])
  } finally {
    global.fetch = originalFetch
    if (originalSecret === undefined) delete process.env.REVALIDATE_SECRET
    else process.env.REVALIDATE_SECRET = originalSecret
    jest.mocked(revalidateTag).mockReset()
  }
})

it("refetches a warmed recommendation rail with current price and stock after catalog revalidation", async () => {
  const originalFetch = global.fetch
  const originalSecret = process.env.REVALIDATE_SECRET
  try {
    resetSnapshotMemory()
    primeSnapshotMemory(snapshotOf([row("SRC"), row("A"), row("B")]), Date.now())
    let price = 40
    let stock = 10
    let cached: Awaited<ReturnType<typeof alsoBought>> | undefined
    const scope = { resolve: () => ({ graph: async ({ entity, filters }: { entity: string; filters: { id: string[] } }) => ({
      data: filters.id.map((id) => entity === "product" ? { id, handle: id.toLowerCase(), title: id, status: "published", sales_channels: [{ id: "sc_1" }], variants: [{ id: `${id}_v1` }] }
        : { id, manage_inventory: true, calculated_price: { calculated_amount: price } }),
    }) }) as never }
    jest.mocked(getWholeLineAvailability).mockImplementation(async (_query, { variant_ids }) => Object.fromEntries(
      variant_ids.map((id) => [id, { availability: id === "A_v1" ? stock : 10 }])
    ) as never)
    global.fetch = jest.fn(async (_url, options) => {
      expect((options as RequestInit & { next: { tags: string[] } }).next.tags).toContain("recommendations")
      cached ??= await alsoBought(scope, "SRC", 2)
      return Response.json(cached)
    })
    jest.mocked(revalidateTag).mockImplementation((tag) => { if (tag === "recommendations") cached = undefined })
    expect((await getAlsoBought("SRC")).map((card) => card.from_price)).toEqual([40, 40])
    price = 27
    stock = 0
    expect((await getAlsoBought("SRC")).map((card) => card.from_price)).toEqual([40, 40])
    process.env.REVALIDATE_SECRET = "test-secret-with-at-least-thirty-two-characters"
    const response = await POST(new Request("https://example.com/api/revalidate", {
      method: "POST", headers: { "x-revalidate-secret": process.env.REVALIDATE_SECRET },
      body: JSON.stringify({ products: [{ id: "A", handle: "a" }] }),
    }))
    expect(response.status).toBe(200)
    expect(await getAlsoBought("SRC")).toEqual([expect.objectContaining({ id: "B", from_price: 27, in_stock: true })])
  } finally {
    global.fetch = originalFetch
    if (originalSecret === undefined) delete process.env.REVALIDATE_SECRET
    else process.env.REVALIDATE_SECRET = originalSecret
    jest.mocked(revalidateTag).mockReset()
  }
})

it.each(["also-bought", "for-you", "buy-again", "recently-viewed"])("refreshes changed variant membership through %s after a successful invalidation", async (rail) => {
  const originalFetch = global.fetch
  const originalSecret = process.env.REVALIDATE_SECRET
  try {
    resetSnapshotMemory()
    const snapshot = snapshotOf([row("SRC"), row("AAA")], [], ["AAA_v1"])
    primeSnapshotMemory(snapshot, Date.now())
    let variants = [{ id: "AAA_v1" }]
    let cached: { items: RecommendationCard[] } | undefined
    const scope = { resolve: () => ({ graph: async ({ entity, filters }: { entity: string; filters: { id: string[] } }) => {
      if (entity === "order") return { data: [order("one", { lines: [{ product: "AAA", variant: variants[0]?.id ?? "AAA_v2" }] })] }
      return { data: filters.id.map((id) => entity === "product"
        ? { id, handle: id.toLowerCase(), title: id, status: "published", sales_channels: [{ id: "sc_1" }], variants: id === "AAA" ? variants : [{ id: "SRC_v1" }] }
        : { id, manage_inventory: true, calculated_price: { calculated_amount: id === "AAA_v2" ? 27 : 40 } }) }
    } }) as never }
    getWholeLineAvailability.mockImplementation(async (_query, { variant_ids }) => Object.fromEntries(
      variant_ids.map((id) => [id, { availability: id === "AAA_v1" ? 0 : 10 }])
    ))
    global.fetch = jest.fn(async () => {
      const read = () => rail === "also-bought" ? alsoBought(scope, "SRC", 2)
        : rail === "for-you" ? forYou(scope, { customerId: null, viewedIds: ["SRC"], limit: 2 })
        : rail === "buy-again" ? buyAgain(scope, "cus_test", 2) : recentlyViewed(scope, ["AAA"])
      if (rail === "also-bought") cached ??= await read()
      return Response.json(rail === "also-bought" ? cached : await read())
    })
    jest.mocked(revalidateTag).mockImplementation((tag) => { if (tag === "recommendations") cached = undefined })
    const read = async () => rail === "also-bought" ? getAlsoBought("SRC")
      : rail === "for-you" ? (await getForYou({ viewed: ["SRC"] })).items
      : rail === "buy-again" ? (await getBuyAgain({ authorization: "Bearer example" })).items
      : getRecentlyViewedCards(["AAA"])
    await read()
    variants = [{ id: "AAA_v2" }]
    process.env.REVALIDATE_SECRET = "test-secret-with-at-least-thirty-two-characters"
    const invalidate = () => POST(new Request("https://example.com/api/revalidate", {
      method: "POST", headers: { "x-revalidate-secret": process.env.REVALIDATE_SECRET! },
      body: JSON.stringify({ products: [{ id: "AAA", handle: "aaa" }] }),
    }))
    expect((await invalidate()).status).toBe(200)
    expect(await read()).toEqual([expect.objectContaining({ id: "AAA", from_price: 27, in_stock: true })])
    expect(snapshot.products.AAA.variants.map((v: { id: string }) => v.id)).toEqual(["AAA_v1"])
    variants = []
    expect((await invalidate()).status).toBe(200)
    expect(await read()).toEqual([])
  } finally {
    global.fetch = originalFetch
    if (originalSecret === undefined) delete process.env.REVALIDATE_SECRET
    else process.env.REVALIDATE_SECRET = originalSecret
    jest.mocked(revalidateTag).mockReset()
  }
})
