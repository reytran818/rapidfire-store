// Run the real validation handler without booting the workflow engine.
jest.mock("@medusajs/framework/workflows-sdk", () => ({
  createStep: (_name: string, handler: unknown) => handler,
  StepResponse: class {
    constructor(public result: unknown) {}
  },
}))

import { loadCashAppByOrder, loadCashAppByPayment } from "../lib/load"
import { validateCashAppCancelStep } from "../workflows/steps/validate-cancel"

const cashApp = {
  id: "pay_cashapp", provider_id: "pp_cashapp_default", amount: 10, currency_code: "usd",
  canceled_at: "2026-10-01T01:00:00Z",
  payment_collection: { order: { id: "order_test" } },
}

function world(other: Record<string, unknown>) {
  const graph = jest.fn(async ({ entity }: { entity: string }) => ({ data: entity === "payment" ? [cashApp] : [{
    id: "order_test", status: "pending", created_at: "2026-10-01T00:00:00Z", fulfillments: [],
    payment_collections: [
      { id: "pc_cashapp", payments: [cashApp] },
      { id: "pc_other", payments: [{ id: "pay_other", amount: 10, currency_code: "usd", ...other }] },
    ],
  }] }))
  const logger = { warn: jest.fn() }
  const services = { query: { graph }, logger, cashAppLedger: { listCashAppPayments: async () => [] } }
  const container = { resolve: (key: keyof typeof services) => services[key] }
  return { container, graph, logger }
}

describe.each([loadCashAppByOrder, loadCashAppByPayment])("Cancel unpaid via %p", (load) => {
  it.each([
    { provider_id: "pp_card_default", captured_at: "2026-10-01T02:00:00Z", captures: [{ id: "cap_1" }] },
    { provider_id: "pp_card_default", captures: [{ id: "cap_partial" }] },
    { provider_id: "pp_card_default", captured_at: "2026-10-01T02:00:00Z" },
    { provider_id: "pp_card_default", canceled_at: "2026-10-01T03:00:00Z", captures: [{ id: "cap_partial" }] },
    { provider_id: "pp_cashapp_default", captures: [{ id: "cap_partial" }] },
    { provider_id: "pp_card_default" },
    { provider_id: "pp_crypto_default" },
  ])("refuses whole-order cancellation with another payment %p", async (other) => {
    const t = world(other)
    const loaded = await load(t.container as never, load === loadCashAppByOrder ? "order_test" : "pay_cashapp")
    await expect((validateCashAppCancelStep as unknown as Function)(
      { loaded }, { container: t.container }
    )).rejects.toThrow(/cannot be canceled as unpaid/)
    expect(t.logger.warn).toHaveBeenCalledWith(expect.stringContaining("UNPAID CASH APP ORDER NEEDS STAFF ACTION"))
    const orderRead = t.graph.mock.calls.find(([args]) => args.entity === "order")![0]
    expect(orderRead).toMatchObject({ fields: expect.arrayContaining([
      "payment_collections.payments.captures.id", "payment_collections.payments.captured_at",
      "payment_collections.payments.canceled_at", "payment_collections.payments.provider_id",
    ]) })
  })

  it("still permits cancellation when every other payment is canceled without captures", async () => {
    const t = world({ provider_id: "pp_card_default", canceled_at: "2026-10-01T03:00:00Z" })
    const loaded = await load(t.container as never, load === loadCashAppByOrder ? "order_test" : "pay_cashapp")
    await expect((validateCashAppCancelStep as unknown as Function)(
      { loaded }, { container: t.container }
    )).resolves.toMatchObject({ result: { cancel: true } })
  })
})
