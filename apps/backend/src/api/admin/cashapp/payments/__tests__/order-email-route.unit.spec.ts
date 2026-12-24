import { GET } from "../../orders/[id]/route"
import { callerCan } from "../../../../../lib/costing/access"

jest.mock("../../../../../lib/costing/access", () => ({ callerCan: jest.fn() }))
jest.mock("../../../../../modules/cashapp-payment/lib/config", () => ({ loadCashAppConfig: () => ({ autoCancelHours: 48, reportedGraceHours: 24 }) }))
jest.mock("../../../../../modules/cashapp-payment/lib/load", () => ({
  ...jest.requireActual("../../../../../modules/cashapp-payment/lib/load"),
  loadCashAppByOrder: async () => ({
    payment: { id: "pay_1", amount_cents: 2000, currency_code: "usd", reference: "RF-7K2Q", capture_count: 0 },
    order: { id: "order_1", display_id: 1, status: "pending", created_at: "2026-01-01", email: "buyer@example.com" }, record: null,
  }),
}))

it.each([false, true])("the order widget endpoint enforces email export visibility %s", async (canExport) => {
  jest.mocked(callerCan).mockResolvedValue(canExport)
  const res = { json: jest.fn() }
  await GET({ params: { id: "order_1" }, scope: {} } as never, res as never)
  const view = res.json.mock.calls[0][0].cashapp
  expect(view.reference).toBe("RF-7K2Q")
  expect(view.email === "buyer@example.com").toBe(canExport)
  if (!canExport) expect(view.email).not.toContain("buyer")
})
