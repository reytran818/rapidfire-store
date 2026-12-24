import { GET } from "../route"
import { loadHealthProducts } from "../../../../lib/catalog-health/load"
import type { HealthProduct } from "../../../../lib/catalog-health/evaluate"

jest.mock("../../../../lib/catalog-health/load", () => ({ loadHealthProducts: jest.fn() }))

const product = (over: Partial<HealthProduct>): HealthProduct => ({
  id: "p",
  handle: "p",
  title: "P",
  status: "published",
  thumbnail: "https://example.com/a.webp",
  images: [],
  brand: "acme",
  category_count: 1,
  variants: [{ id: "v", title: "1/8", usd_price: 30, stock: "ok" }],
  lab_applicable: true,
  coa_backed: true,
  effects_ai_suggested: false,
  has_description: true,
  in_sales_channel: true,
  ...over,
})

const call = async (query: Record<string, unknown>) => {
  const json = jest.fn()
  await GET({ query, scope: {} } as never, { json } as never)
  return json.mock.calls[0][0]
}

describe("GET /admin/catalog-health", () => {
  beforeEach(() => {
    ;(loadHealthProducts as jest.Mock).mockResolvedValue([
      product({ id: "a", handle: "a", title: "A", thumbnail: null }),
      product({ id: "b", handle: "b", title: "B", brand: null, coa_backed: false }),
      product({ id: "c", handle: "c", title: "C", status: "draft", thumbnail: null }),
      product({ id: "d", handle: "d", title: "D" }),
    ])
  })

  it("returns counts by status, the per-flag summary and the flagged published products", async () => {
    const body = await call({})
    expect(body.counts).toMatchObject({ published: 3, draft: 1, total: 4 })
    expect(body.published_checked).toBe(3)
    expect(body.published_with_issues).toBe(2)
    expect(body.summary).toMatchObject({ no_thumbnail: 1, no_brand: 1, lab_not_certificate_backed: 1 })
    expect(body.items.map((i: { product_id: string }) => i.product_id)).toEqual(["b", "a"])
    expect(body.count).toBe(2)
  })

  it("status=draft is the readiness view: drafts are judged, published are not", async () => {
    const body = await call({ status: "draft" })
    expect(body.status).toBe("draft")
    expect(body.checked).toBe(1)
    expect(body.items.map((i: { product_id: string }) => i.product_id)).toEqual(["c"])
    expect(body.published_with_issues).toBeNull()
    expect(body.published_checked).toBe(3)
  })

  it("rejects an unknown status", async () => {
    await expect(call({ status: "archived" })).rejects.toThrow(/status/)
  })

  it("filters by one flag and pages", async () => {
    const body = await call({ flag: "no_brand", limit: 1 })
    expect(body.items.map((i: { product_id: string }) => i.product_id)).toEqual(["b"])
    expect(body.count).toBe(1)
    expect(body.limit).toBe(1)
  })

  it("rejects an unknown flag", async () => {
    await expect(call({ flag: "nonsense" })).rejects.toThrow(/flag/)
  })
})
