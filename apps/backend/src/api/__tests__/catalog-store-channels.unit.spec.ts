jest.mock("../../lib/deals/bundle-service", () => ({
  loadDeal: jest.fn(async () => ({ variations: [{ total_units: 1 }], default_variation_index: 0 })),
  variationOf: jest.fn(() => ({ total_units: 1 })),
  listBuilderProducts: jest.fn(async () => []),
  prepareBundle: jest.fn(async () => ({ total_cents: 100 })),
}))
jest.mock("../../lib/deals/public-view", () => ({ publicDeal: (deal: unknown) => deal }))
jest.mock("../../lib/search/smart-search", () => ({
  smartSearch: jest.fn(async () => ({ hits: [], took_ms: 0 })), clampLimit: () => 24,
}))
jest.mock("../../lib/search/suggest", () => ({ suggest: jest.fn(async () => ({ products: [], took_ms: 0 })) }))
jest.mock("../../lib/search/rate-limit", () => ({
  hit: jest.fn(async () => ({ allowed: true })), limitsFor: () => ({}), loadLimits: () => ({}),
}))
jest.mock("../../lib/search/budget", () => ({ getSearchBudget: () => ({}) }))

import { GET as products } from "../store/deals/[id]/products/route"
import { POST as quote } from "../store/deals/[id]/quote/route"
import { GET as search } from "../store/smart-search/route"
import { GET as suggest } from "../store/smart-search/suggest/route"
import { loadStoreContext } from "../../lib/deals/catalog"
import { listBuilderProducts, prepareBundle } from "../../lib/deals/bundle-service"
import { smartSearch } from "../../lib/search/smart-search"
import { suggest as suggestProducts } from "../../lib/search/suggest"

const graph = jest.fn(async ({ entity }: { entity: string }) => ({ data: entity === "store"
  ? [{ default_sales_channel_id: "sc_default" }]
  : [{ id: "reg_us", currency_code: "usd" }] }))
const scope = { resolve: () => ({ graph, info: jest.fn() }) }
const request = (ids?: string[]) => ({
  scope, params: { id: "deal_fixture" }, query: {},
  validatedBody: { variation_index: 0, selections: [{ product_id: "prod_a", quantity: 1 }] },
  publishable_key_context: ids === undefined ? undefined : { sales_channel_ids: ids },
})
const response = () => ({ json: jest.fn(), setHeader: jest.fn() })

beforeEach(() => jest.clearAllMocks())

it.each([products, quote, search, suggest])("rejects an empty key channel set before catalog access (%#)", async (handler) => {
  await expect(handler(request([]) as never, response() as never)).rejects.toMatchObject({ type: "invalid_data" })
  expect(graph).not.toHaveBeenCalled()
  expect(listBuilderProducts).not.toHaveBeenCalled()
  expect(prepareBundle).not.toHaveBeenCalled()
  expect(smartSearch).not.toHaveBeenCalled()
  expect(suggestProducts).not.toHaveBeenCalled()
})

it.each([products, quote, search, suggest])("rejects a missing key channel context (%#)", async (handler) => {
  await expect(handler(request() as never, response() as never)).rejects.toMatchObject({ type: "invalid_data" })
})

it("rejects even an incomplete quote for an empty key", async () => {
  const req = request([])
  req.validatedBody.selections = []
  await expect(quote(req as never, response() as never)).rejects.toMatchObject({ type: "invalid_data" })
})

it.each([products, quote])("uses the linked request channel instead of the store default (%#)", async (handler) => {
  await handler(request(["sc_web"]) as never, response() as never)
  const calls = handler === products ? jest.mocked(listBuilderProducts).mock.calls : jest.mocked(prepareBundle).mock.calls
  expect(JSON.stringify(calls)).toContain("sc_web")
  expect(JSON.stringify(calls)).not.toContain("sc_default")
})

it("retains the default channel for internal store-context callers", async () => {
  expect(await loadStoreContext(scope as never)).toMatchObject({ sales_channel_id: "sc_default" })
})
