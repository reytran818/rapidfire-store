import { GET } from "../route"
import { loadPaidCheckTotal } from "../../../../../../modules/cashapp-payment/lib/fulfillment-guard"

jest.mock("../../../../../../lib/delivery/orders", () => ({
  orderDeliveryView: jest.fn(async () => ({ window: "w" })),
}))
jest.mock("../../../../../../modules/cashapp-payment/lib/fulfillment-guard", () => ({
  ...jest.requireActual("../../../../../../modules/cashapp-payment/lib/fulfillment-guard"),
  loadPaidCheckTotal: jest.fn(),
}))

const pay = (extra: Record<string, unknown> = {}) => ({
  provider_id: "pp_crypto_default",
  amount: 50,
  captured_at: null,
  canceled_at: null,
  ...extra,
})

function run(order: Record<string, unknown>) {
  const graph = jest.fn(async () => ({ data: [{ created_at: "2030-01-01", fulfillments: [], ...order }] }))
  const json = jest.fn()
  const req = { params: { id: "order_1" }, scope: { resolve: jest.fn(() => ({ graph })) } }
  return { graph, json, call: () => GET(req as never, { json, setHeader: jest.fn() } as never) }
}

describe("GET /store/orders/:id/delivery paid state", () => {
  it("requests every payment field the guard rule reads and passes the shared total", async () => {
    ;(loadPaidCheckTotal as jest.Mock).mockResolvedValue(0)
    const t = run({ payment_collections: [{ status: "not_paid", payments: [] }] })
    await t.call()
    const fields: string[] = (t.graph.mock.calls as any)[0][0].fields
    for (const f of ["amount", "raw_amount", "captured_at", "canceled_at", "provider_id"]) {
      expect(fields).toContain(`payment_collections.payments.${f}`)
    }
    expect((loadPaidCheckTotal as jest.Mock).mock.calls[0][1]).toBe("order_1")
    expect(t.json.mock.calls[0][0].timeline.paid).toBe(true)
  })

  it("is not paid for a completed collection holding only a canceled payment", async () => {
    ;(loadPaidCheckTotal as jest.Mock).mockResolvedValue(50)
    const t = run({
      payment_collections: [{ status: "completed", payments: [pay({ captured_at: "2026-01-01", canceled_at: "2026-01-02" })] }],
    })
    await t.call()
    expect(t.json.mock.calls[0][0].timeline.paid).toBe(false)
  })
})
