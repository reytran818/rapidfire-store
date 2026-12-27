import { MAX_CUSTOMER_REPORTS } from "../lib/decisions"
import { validateCashAppReportStep } from "../workflows/steps/validate-report"

jest.mock("@medusajs/framework/workflows-sdk", () => ({
  createStep: (_name: string, invoke: unknown) => invoke,
}))

it.each([
  [{ captured_at: new Date() }, {}, {}, "already confirmed"],
  [{ canceled_at: new Date() }, {}, {}, "canceled"],
  [{}, { status: "canceled" }, {}, "canceled"],
  [{}, {}, { customer_report_count: MAX_CUSTOMER_REPORTS }, "already have"],
] as const)("tags a terminal report refusal for the shopper %#", async (payment, order, record, message) => {
  const validate = validateCashAppReportStep as unknown as (input: unknown) => Promise<unknown>
  await expect(validate({ loaded: { payment, order, record } })).rejects.toMatchObject({
    code: "shopper_refusal",
    message: expect.stringContaining(message),
  })
})
