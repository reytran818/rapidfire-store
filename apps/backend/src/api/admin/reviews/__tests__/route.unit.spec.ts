import { GET } from "../route"
import { reviewService } from "../../../../lib/reviews/service"

jest.mock("../../../../lib/reviews/service", () => ({ reviewService: jest.fn() }))

// 2,100 pending reviews: more than the old 2,000-row read, so the queue must still show every one.
const pending = Array.from({ length: 2100 }, (_, i) => ({
  id: `rev_${i}`,
  product_id: "prod_1",
  product_title: "Flower",
  product_handle: "flower",
  customer_id: `cus_${i}`,
  order_id: "order_1",
  rating: 5,
  title: null,
  body: `review ${i}`,
  original_title: null,
  original_body: null,
  display_name: "Verified customer",
  status: "pending",
  screening: null,
  staff_note: null,
  moderated_by: null,
  moderated_at: null,
  report_count: i === 2099 ? 1 : 0,
  created_at: new Date(Date.UTC(2026, 0, 1) - i * 1000).toISOString(),
}))

const listReviews = jest.fn(async (filters: { status?: string }, config: { skip?: number; take?: number }) => {
  const rows = filters.status === "pending" ? pending : []
  return rows.slice(config?.skip ?? 0, (config?.skip ?? 0) + (config?.take ?? rows.length))
})

const response = () => ({ json: jest.fn(), setHeader: jest.fn() })

describe("GET /admin/reviews", () => {
  beforeEach(() => {
    listReviews.mockClear()
    ;(reviewService as jest.Mock).mockReturnValue({ listReviews })
  })

  it("counts every pending review, not only the first 2,000", async () => {
    const res = response()
    await GET({ query: { status: "pending" } } as never, res as never)
    expect(res.json.mock.calls[0][0].count).toBe(2100)
    expect(res.json.mock.calls[0][0].counts.pending).toBe(2100)
  })

  it("pages the queue with offset and limit, reported flagged-or-reported first", async () => {
    const res = response()
    await GET({ query: { status: "pending", limit: "10", offset: "0" } } as never, res as never)
    const body = res.json.mock.calls[0][0]
    expect(body.reviews).toHaveLength(10)
    expect(body.reviews[0].id).toBe("rev_2099")
  })

  it("returns the next page at the requested offset", async () => {
    const res = response()
    await GET({ query: { status: "pending", limit: "10", offset: "2090" } } as never, res as never)
    const body = res.json.mock.calls[0][0]
    // The reported review sits first, so position n of the queue holds rev_(n-1) for n >= 1.
    expect(body.reviews.map((r: { id: string }) => r.id)).toEqual(Array.from({ length: 10 }, (_, i) => `rev_${2089 + i}`))
  })
})
