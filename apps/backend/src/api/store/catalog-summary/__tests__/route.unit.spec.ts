const run = jest.fn()
const take = jest.fn()
jest.mock("../../../../workflows/catalog-summary", () => ({
  catalogSummaryWorkflow: () => ({ run }),
}))
jest.mock("../../../../lib/rate-limit/store", () => ({
  getRateLimitStore: () => ({ take }),
}))
import { GET } from "../route"
const call = (query: Record<string, unknown>, channels = ["sc_test"]) => {
  const res = {
    setHeader: jest.fn(),
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  }
  return {
    res,
    promise: GET(
      {
        query,
        publishable_key_context: { sales_channel_ids: channels },
        scope: {},
      } as never,
      res as never
    ),
  }
}
beforeEach(() => {
  jest.clearAllMocks()
  take.mockResolvedValue({ allowed: true })
  run.mockResolvedValue({ result: { rails: [] } })
})
it("uses only the publishable key channel and explicit region, never a shopper-supplied channel", async () => {
  const { res, promise } = call({
    region_id: "reg_test",
    sales_channel_id: "sc_other",
  })
  await promise
  expect(run).toHaveBeenCalledWith({
    input: {
      region_id: "reg_test",
      sales_channel_id: "sc_test",
      window_days: 30,
    },
  })
  expect(res.setHeader).toHaveBeenCalledWith(
    "Cache-Control",
    "private, no-store"
  )
  expect(res.json).toHaveBeenCalledWith({ rails: [] })
})
it.each([
  { region_id: "bad" },
  { region_id: "reg_test", window_days: 0 },
  { region_id: "reg_test", window_days: "NaN" },
])("rejects invalid aggregate inputs: %j", async (query) => {
  await expect(call(query).promise).rejects.toThrow()
  expect(run).not.toHaveBeenCalled()
})
it.each([[], ["sc_a", "sc_b"]])(
  "requires one unambiguous channel",
  async (...channels) => {
    await expect(
      call({ region_id: "reg_test" }, channels as string[]).promise
    ).rejects.toThrow()
  }
)
it("bounds aggregate work and answers 429 with Retry-After", async () => {
  take.mockResolvedValue({ allowed: false })
  const { res, promise } = call({ region_id: "reg_test" })
  await promise
  expect(res.status).toHaveBeenCalledWith(429)
  expect(res.setHeader).toHaveBeenCalledWith("Retry-After", "30")
  expect(run).not.toHaveBeenCalled()
})
