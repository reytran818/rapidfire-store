jest.mock("../../../../lib/search/smart-search", () => ({ ...jest.requireActual("../../../../lib/search/smart-search"), smartSearch: jest.fn() }))
jest.mock("../../../../lib/forecasting/search-demand", () => ({ recordSearchDemand: jest.fn() }))
jest.mock("../../../../lib/search/rate-limit", () => ({
  hit: jest.fn(async () => ({ allowed: true, retry_after_sec: 0 })),
  limitsFor: jest.fn(() => ({ search_per_minute: 100 })),
  loadLimits: jest.fn(() => ({})),
}))
jest.mock("../../../../lib/rate-limit/store", () => ({ getRateLimitStore: jest.fn(() => ({})) }))
jest.mock("../../../../lib/search/store", () => ({ getSharedStore: jest.fn(() => ({})) }))
jest.mock("../../../../lib/search/service-db", () => ({ createSearchDb: jest.fn(() => ({})) }))
jest.mock("../../../../lib/search/budget", () => ({ getSearchBudget: jest.fn(() => ({})) }))

import { GET } from "../route"
import { smartSearch } from "../../../../lib/search/smart-search"
import { recordSearchDemand } from "../../../../lib/forecasting/search-demand"

const run = async (query: Record<string, string>) => {
  const req = {
    query,
    publishable_key_context: { sales_channel_ids: ["sc_a"] },
    socket: { remoteAddress: "203.0.113.7" },
    headers: {},
    scope: { resolve: jest.fn(() => ({ info: jest.fn() })) },
  }
  const res = { setHeader: jest.fn(), json: jest.fn(), status: jest.fn() }
  res.status.mockReturnValue(res)
  await GET(req as any, res as any)
}

beforeEach(() => {
  jest.clearAllMocks()
  ;(smartSearch as jest.Mock).mockResolvedValue({ hits: [], total: 30, relaxed: true, took_ms: 1 })
})

// Audit 8, finding 3: paging one relaxed or low-result search must count it once as lost demand.
it("records lost demand for the first page only", async () => {
  await run({ q: "gummies party", offset: "0" })
  await run({ q: "gummies party", offset: "24" })
  await run({ q: "gummies party", offset: "48" })
  expect(smartSearch).toHaveBeenCalledTimes(3)
  expect(recordSearchDemand).toHaveBeenCalledTimes(1)
  expect((recordSearchDemand as jest.Mock).mock.calls[0][0]).toBe("gummies party")
})

it("records a search with no offset (the first page)", async () => {
  await run({ q: "gummies party" })
  expect(recordSearchDemand).toHaveBeenCalledTimes(1)
})
