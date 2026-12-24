import buildForecast from "../build-forecast"
import weeklyBuyingBrief from "../weekly-buying-brief"
import weeklyComplianceReminder from "../weekly-compliance-reminder"
import lowStockDigest from "../low-stock-digest"
import { runLowStockDigest } from "../../lib/inventory/low-stock/run"

jest.mock("../../lib/inventory/low-stock/run", () => ({ runLowStockDigest: jest.fn(async () => ({ status: "skipped" })) }))

// framework/dist/jobs/job-loader.js calls handler(container, { scheduledFor: Date }).
// Outside the business windows, no reads or email delivery should be attempted.
describe("Medusa scheduled job context", () => {
  const timestamp = Date.parse("2026-10-18T19:00:00Z")
  const logger = { info: jest.fn(), error: jest.fn() }
  const container: any = { resolve: jest.fn(() => logger) }
  beforeEach(() => { jest.spyOn(Date, "now").mockReturnValue(timestamp) })
  afterEach(() => { jest.restoreAllMocks(); jest.clearAllMocks() })
  it.each([buildForecast, weeklyBuyingBrief, weeklyComplianceReminder, lowStockDigest])("%p ignores scheduler context and invalid test clocks", async (job) => {
    for (const context of [{ scheduledFor: new Date(timestamp) }, NaN, Infinity, "invalid"]) {
      await expect(job(container, context as never)).resolves.toBeUndefined()
    }
    expect(logger.error).not.toHaveBeenCalled()
    if (job === lowStockDigest) expect(runLowStockDigest).toHaveBeenCalledWith(container, { now: timestamp })
  })
  it("preserves the finite numeric clock used by tests", async () => {
    await lowStockDigest(container, timestamp - 1000)
    expect(runLowStockDigest).toHaveBeenCalledWith(container, { now: timestamp - 1000 })
  })
})
