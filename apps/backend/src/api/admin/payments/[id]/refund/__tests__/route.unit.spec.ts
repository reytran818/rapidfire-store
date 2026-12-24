const run = jest.fn()
const workflow = jest.fn((..._args: unknown[]) => ({ run }))
const orderId = jest.fn()
const refetch = jest.fn()
jest.mock("../../../../../../workflows/loyalty/refund-payment", () => ({ allocatedRefundPaymentWorkflow: (...args: unknown[]) => workflow(...args) }))
jest.mock("../../../../../../lib/loyalty/earning", () => ({ orderIdOfPayment: (...args: unknown[]) => orderId(...args) }))
jest.mock("@medusajs/medusa/api/admin/payments/helpers", () => ({ refetchPayment: (...args: unknown[]) => refetch(...args) }))
import { POST } from "../route"

it("routes every staff refund through allocation validation with the authenticated actor", async () => {
  orderId.mockResolvedValue("order_1")
  refetch.mockResolvedValue({ id: "pay_1" })
  const req = { scope: {}, headers: { "idempotency-key": "operation_1" }, params: { id: "pay_1" }, validatedBody: { amount: 50, note: "allocation" }, auth_context: { actor_id: "staff_1" }, queryConfig: { fields: ["id"] } }
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  await POST(req as never, res as never)
  expect(run).toHaveBeenCalledWith({ input: { operation_key: "operation_1", payment_id: "pay_1", order_id: "order_1", amount: 50, note: "allocation", created_by: "staff_1" } })
  expect(res.json).toHaveBeenCalledWith({ payment: { id: "pay_1" } })
})
