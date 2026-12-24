const run = jest.fn()
const take = jest.fn()
jest.mock("../../../../workflows/catalog-cards", () => ({ catalogCardsWorkflow: () => ({ run }) }))
jest.mock("../../../../lib/rate-limit/store", () => ({ getRateLimitStore: () => ({ take }) }))
import { GET } from "../route"

const call = (query: Record<string, unknown>, channels = ["sc_test"]) => {
  const res = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() }
  return { res, promise: GET({ query, publishable_key_context: { sales_channel_ids: channels }, scope: {} } as never, res as never) }
}

beforeEach(() => {
  jest.clearAllMocks()
  take.mockResolvedValue({ allowed: true })
  run.mockResolvedValue({ result: { products: [], count: 0 } })
})

it("uses only the publishable key channel, the region and the category, never a shopper-supplied channel", async () => {
  const { res, promise } = call({ region_id: "reg_test", category_id: "pcat_1", sales_channel_id: "sc_other" })
  await promise
  expect(run).toHaveBeenCalledWith({ input: { region_id: "reg_test", sales_channel_id: "sc_test", category_id: "pcat_1", offset: 0, limit: 500 } })
  expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store")
  expect(res.json).toHaveBeenCalledWith({ products: [], count: 0 })
})

it("lists the whole channel when no category is named", async () => {
  await call({ region_id: "reg_test" }).promise
  expect(run).toHaveBeenCalledWith({ input: { region_id: "reg_test", sales_channel_id: "sc_test", offset: 0, limit: 500 } })
})

it("passes a page through", async () => {
  await call({ region_id: "reg_test", offset: "150", limit: "150" }).promise
  expect(run).toHaveBeenCalledWith({ input: { region_id: "reg_test", sales_channel_id: "sc_test", offset: 150, limit: 150 } })
})

it.each([
  { region_id: "bad" }, { region_id: "reg_test", category_id: "x;drop" }, { region_id: "reg_test", category_id: ["pcat_1"] },
  { region_id: "reg_test", offset: "-1" }, { region_id: "reg_test", limit: "0" }, { region_id: "reg_test", limit: "501" },
  { region_id: "reg_test", offset: "1.5" },
])(
  "rejects invalid inputs: %j",
  async (query) => {
    await expect(call(query).promise).rejects.toThrow()
    expect(run).not.toHaveBeenCalled()
  }
)

it.each([[], ["sc_a", "sc_b"]])("requires exactly one key channel: %j", async (...channels) => {
  await expect(call({ region_id: "reg_test" }, channels).promise).rejects.toThrow()
})

it("answers 429 over the shared limit without reading the catalog", async () => {
  take.mockResolvedValue({ allowed: false })
  const { res, promise } = call({ region_id: "reg_test" })
  await promise
  expect(res.status).toHaveBeenCalledWith(429)
  expect(run).not.toHaveBeenCalled()
})
