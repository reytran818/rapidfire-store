import { POST } from "../route"
import { addTrackingToShipped, loadOrderForActions, shipOrder } from "../../../../../../../lib/staff/order-actions"

jest.mock("../../../../../../../lib/staff/gate", () => ({ annotateAudit: jest.fn() }))
jest.mock("../../../../../../../lib/staff/order-actions", () => ({
  addTrackingToShipped: jest.fn(async () => ({ status: "done", message: "Tracking added" })),
  shipOrder: jest.fn(async () => ({ status: "done", message: "shipped" })),
  loadOrderForActions: jest.fn(),
  openFulfillments: () => [],
}))

const req = (body: Record<string, unknown>) =>
  ({ params: { id: "order_1" }, body, scope: {}, auth_context: { actor_id: "user_1", actor_type: "user" } }) as never

describe("POST /admin/staff/orders/:id/tracking (audit F3)", () => {
  it("adds the number to a fulfillment that is already shipped, and re-sends the email only on request", async () => {
    ;(loadOrderForActions as jest.Mock).mockResolvedValue({ fulfillments: [{ id: "ful_1", shipped_at: "2026-01-01T00:00:00Z", canceled_at: null }] })
    await POST(req({ fulfillment_id: "ful_1", tracking_number: "1Z999AA10123456784", resend_email: true }), { json: jest.fn() } as never)
    expect(addTrackingToShipped).toHaveBeenCalledWith({}, "order_1", expect.objectContaining({ fulfillmentId: "ful_1", resendEmail: true }))
    expect(shipOrder).not.toHaveBeenCalled()
  })

  it("still ships an open fulfillment with its number", async () => {
    ;(addTrackingToShipped as jest.Mock).mockClear()
    ;(loadOrderForActions as jest.Mock).mockResolvedValue({ fulfillments: [{ id: "ful_2", shipped_at: null, canceled_at: null }] })
    await POST(req({ fulfillment_id: "ful_2", tracking_number: "1Z999AA10123456784" }), { json: jest.fn() } as never)
    expect(shipOrder).toHaveBeenCalledTimes(1)
    expect(addTrackingToShipped).not.toHaveBeenCalled()
  })
})
