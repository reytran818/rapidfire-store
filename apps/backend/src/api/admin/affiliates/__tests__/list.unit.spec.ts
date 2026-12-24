import { GET } from "../route"
import { affiliateService } from "../../../../lib/affiliate/service"

jest.mock("../../../../lib/affiliate/service", () => ({ affiliateService: jest.fn() }))
jest.mock("../../../../lib/affiliate/views", () => ({
  allReferrals: jest.fn(async () => []),
  clickTotals: jest.fn(async () => new Map()),
  totalsOf: jest.fn(() => ({})),
}))

// 1,100 affiliates: more than the old 1,000-row read, so the list and its count must cover all of them.
const affiliates = Array.from({ length: 1100 }, (_, i) => ({
  id: `aff_${i}`,
  name: `Affiliate ${i}`,
  email: `aff${i}@example.com`,
  status: i === 1099 ? "pending" : "active",
  source: "staff",
  customer_id: null,
  commission_rate_percent: 10,
  created_at: new Date(Date.UTC(2026, 0, 1) - i * 1000).toISOString(),
}))

const listAffiliates = jest.fn(async (_filters: unknown, config: { skip?: number; take?: number }) =>
  affiliates.slice(config?.skip ?? 0, (config?.skip ?? 0) + (config?.take ?? affiliates.length))
)
const listAffiliateCodes = jest.fn(async (_filters: unknown, config: { skip?: number; take?: number }) => {
  const codes = affiliates.map((a) => ({ id: `code_${a.id}`, affiliate_id: a.id, code: `CODE${a.id}` }))
  return codes.slice(config?.skip ?? 0, (config?.skip ?? 0) + (config?.take ?? codes.length))
})

const response = () => ({ json: jest.fn(), setHeader: jest.fn() })

describe("GET /admin/affiliates paging", () => {
  beforeEach(() => {
    ;(affiliateService as jest.Mock).mockReturnValue({
      listAffiliates,
      listAffiliateCodes,
      getSettings: async () => ({}),
    })
  })

  it("counts every affiliate and returns the requested page", async () => {
    const res = response()
    await GET({ query: { limit: "25", offset: "1075" } } as never, res as never)
    const body = res.json.mock.calls[0][0]
    expect(body.count).toBe(1100)
    expect(body.affiliates).toHaveLength(25)
    expect(body.affiliates[0].id).toBe("aff_1075")
    expect(body.limit).toBe(25)
    expect(body.offset).toBe(1075)
  })

  it("counts pending applications across all affiliates", async () => {
    const res = response()
    await GET({ query: {} } as never, res as never)
    expect(res.json.mock.calls[0][0].pending_applications).toBe(1)
  })

  it("lists every affiliate's codes, not only the first 5,000", async () => {
    const res = response()
    await GET({ query: { limit: "1", offset: "0" } } as never, res as never)
    expect(listAffiliateCodes).toHaveBeenCalled()
    const codes = listAffiliateCodes.mock.calls.map(([, c]) => c as { take?: number })
    for (const c of codes) expect(c.take).toBeLessThanOrEqual(500)
  })
})
