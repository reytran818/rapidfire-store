import { GET } from "../route"
import { loadPaidCheckTotals } from "../../../../modules/cashapp-payment/lib/fulfillment-guard"

jest.mock("../../../../lib/delivery/guard", () => ({
  deliveryService: jest.fn(() => ({ listDeliveryHolds: jest.fn(async () => holds) })),
}))
jest.mock("../../../../lib/delivery/availability", () => ({ publicHold: jest.fn((h: unknown) => h) }))
jest.mock("../../../../modules/cashapp-payment/lib/fulfillment-guard", () => ({
  ...jest.requireActual("../../../../modules/cashapp-payment/lib/fulfillment-guard"),
  loadPaidCheckTotals: jest.fn(),
}))

const holds = [
  { order_id: "order_free", zip: "90001", attention_reason: null },
  { order_id: "order_canceled", zip: "90002", attention_reason: null },
  { order_id: "order_paid", zip: "90003", attention_reason: null },
]
const pay = (extra: Record<string, unknown> = {}) => ({
  provider_id: "pp_crypto_default",
  amount: 50,
  captured_at: null,
  canceled_at: null,
  ...extra,
})
const orders = [
  { id: "order_free", status: "pending", payment_collections: [{ status: "not_paid", payments: [] }], fulfillments: [] },
  {
    id: "order_canceled",
    status: "pending",
    payment_collections: [{ status: "completed", payments: [pay({ captured_at: "2026-01-01", canceled_at: "2026-01-02" })] }],
    fulfillments: [],
  },
  {
    id: "order_paid",
    status: "pending",
    payment_collections: [{ status: "completed", payments: [pay({ captured_at: "2026-01-01" })] }],
    fulfillments: [],
  },
]

function run() {
  const graph = jest.fn(async () => ({ data: orders }))
  const json = jest.fn()
  const req = {
    query: { day: "2026-01-05" },
    scope: { resolve: jest.fn(() => ({ graph })) },
  }
  return { graph, json, call: () => GET(req as never, { json } as never) }
}

describe("GET /admin/deliveries paid state", () => {
  beforeEach(() => {
    ;(loadPaidCheckTotals as jest.Mock).mockClear()
    ;(loadPaidCheckTotals as jest.Mock).mockResolvedValue(
      new Map<string, unknown>([
        ["order_free", 0],
        ["order_canceled", 50],
        ["order_paid", 50],
      ])
    )
  })

  it("requests every payment field the guard rule reads", async () => {
    const t = run()
    await t.call()
    const fields: string[] = (t.graph.mock.calls as any)[0][0].fields
    for (const f of ["amount", "raw_amount", "captured_at", "canceled_at", "provider_id"]) {
      expect(fields).toContain(`payment_collections.payments.${f}`)
    }
  })

  it("reads all totals in one call and applies the guard rule, not the collection status", async () => {
    const t = run()
    await t.call()
    expect(loadPaidCheckTotals).toHaveBeenCalledTimes(1)
    expect((loadPaidCheckTotals as jest.Mock).mock.calls[0][1]).toEqual(["order_free", "order_canceled", "order_paid"])
    const body = t.json.mock.calls[0][0]
    const byId = Object.fromEntries(body.orders.map((o: any) => [o.order_id, o.payment_status]))
    expect(byId).toEqual({ order_free: "Paid", order_canceled: "Not paid", order_paid: "Paid" })
  })

  it("never calls an order paid when its total could not be read", async () => {
    ;(loadPaidCheckTotals as jest.Mock).mockResolvedValue(new Map())
    const t = run()
    await t.call()
    const body = t.json.mock.calls[0][0]
    expect(body.orders.find((o: any) => o.order_id === "order_free").payment_status).toBe("Not paid")
  })
})
