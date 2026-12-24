import { GET } from "../route"
import { loadPackLines } from "../../../../lib/packing/load"
import { loadOrderStages } from "../../../../lib/packing/stages"

jest.mock("../../../../lib/inventory/settle", () => ({ dbOf: () => ({}) }))
jest.mock("../../../../lib/delivery/orders", () => ({ orderDeliveryView: async () => null }))
jest.mock("../../../../lib/recommendations/sources", () => ({ loadBrandNames: async () => ({}) }))
jest.mock("../../../../lib/packing/load", () => ({ MAX_PACK_ORDERS: 200, loadPackLines: jest.fn() }))
jest.mock("../../../../lib/packing/stages", () => ({ loadOrderStages: jest.fn() }))

jest.mock("../../../../lib/packing/status", () => ({
  ...jest.requireActual("../../../../lib/packing/status"),
  loadPackOrderStatuses: async () => new Map([
    ["order_paid", { order_id: "order_paid", status: "pending", paid: true, imported: false }],
    ["order_unpaid", { order_id: "order_unpaid", status: "pending", paid: false, imported: false }],
    ["order_unknown", { order_id: "order_unknown", status: "pending", paid: false, imported: false }],
  ]),
}))

const line = (order_id: string, order_number: string) => ({
  order_id, order_number, product_id: "p", variant_id: "v", product_title: "Item", variant_title: null,
  sku: null, category: "Flower", brand: null, quantity: 1,
})

describe("GET /admin/packing-list (audit F4)", () => {
  it("tells which listed orders are unpaid, carries the stage, and names ids that were left out", async () => {
    ;(loadPackLines as jest.Mock).mockResolvedValue([line("order_paid", "1"), line("order_unpaid", "2")])
    ;(loadOrderStages as jest.Mock).mockResolvedValue({
      truncated: false,
      orders: [
        { id: "order_paid", paid: true, order_status: "pending", stage: "paid_unpacked" },
        { id: "order_unpaid", paid: false, order_status: "pending", stage: "awaiting_payment" },
      ],
    })
    const res = { json: jest.fn() }
    await GET({ query: { order_ids: "order_paid,order_unpaid,order_canceled" }, scope: { resolve: () => ({}) } } as never, res as never)
    const body = res.json.mock.calls[0][0]
    const byId = Object.fromEntries(body.orders.map((o: { order_id: string }) => [o.order_id, o]))
    expect(byId.order_paid).toMatchObject({ paid: true, stage: "paid_unpacked", order_status: "pending" })
    expect(byId.order_unpaid).toMatchObject({ paid: false, stage: "awaiting_payment" })
    expect(body.unpaid_count).toBe(1)
    expect(body.skipped_order_ids).toEqual(["order_canceled"])
    expect(JSON.stringify(body)).not.toMatch(/email|address/)
  })

  it("says paid is unknown (null), never unpaid, for an order the stage loader could not find", async () => {
    ;(loadPackLines as jest.Mock).mockResolvedValue([line("order_unknown", "3")])
    ;(loadOrderStages as jest.Mock).mockResolvedValue({ truncated: false, orders: [] })
    const res = { json: jest.fn() }
    await GET({ query: { order_ids: "order_unknown" }, scope: { resolve: () => ({}) } } as never, res as never)
    expect(res.json.mock.calls[0][0].orders[0]).toMatchObject({ paid: null, stage: null })
  })
})
