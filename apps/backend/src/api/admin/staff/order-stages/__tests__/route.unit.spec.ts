import { GET } from "../route"
import { matchRoute } from "../../../../../lib/staff/route-policy"
import { loadOrderStages } from "../../../../../lib/packing/stages"

jest.mock("../../../../../lib/inventory/settle", () => ({ dbOf: () => ({}) }))
jest.mock("../../../../../lib/packing/stages", () => ({
  ...jest.requireActual("../../../../../lib/packing/stages"),
  loadOrderStages: jest.fn(),
}))

describe("GET /admin/staff/order-stages", () => {
  it("answers with counts and late ids only, and passes the threshold through", async () => {
    ;(loadOrderStages as jest.Mock).mockResolvedValue({
      truncated: false,
      orders: [
        { id: "order_1", number: "7", stage: "paid_unpacked", placed_at: "x", paid_at: "y", provider_id: "pp_a", hours_waiting: 30, late: true },
        { id: "order_2", number: "8", stage: "awaiting_payment", placed_at: "x", paid_at: null, provider_id: "pp_cashapp_default", hours_waiting: 90, late: false },
      ],
    })
    const res = { json: jest.fn() }
    await GET({ query: { late_hours: "12" }, scope: {} } as never, res as never)
    expect((loadOrderStages as jest.Mock).mock.calls[0][1]).toMatchObject({ lateHours: 12 })
    const body = res.json.mock.calls[0][0]
    expect(body.counts).toEqual({ awaiting_payment: 1, paid_unpacked: 1, packed_unshipped: 0, shipped: 0, late: 1 })
    expect(body.late.map((o: { id: string }) => o.id)).toEqual(["order_1"])
    expect(JSON.stringify(body)).not.toMatch(/email|amount|address|name/)
  })

  it("is readable with admin.read, so the fulfilment role can read it without reports.view", () => {
    expect(matchRoute("GET", "/admin/staff/order-stages")?.permission).toBe("admin.read")
  })
})
