import { OrderWorkflowEvents } from "@medusajs/framework/utils"
import loyaltyRewards, { config } from "../loyalty-rewards"
import { orderIdOfPayment, reconcileOrderRewards } from "../../lib/loyalty/earning"
import { consumeRedemptionForOrder, restoreRedemptionForOrder } from "../../lib/loyalty/redemption"

jest.mock("../../lib/loyalty/earning", () => ({ orderIdOfPayment: jest.fn(), reconcileOrderRewards: jest.fn() }))
jest.mock("../../lib/loyalty/redemption", () => ({ consumeRedemptionForOrder: jest.fn(), restoreRedemptionForOrder: jest.fn() }))

beforeEach(() => jest.clearAllMocks())

it("reconciles recorded returns directly by order ID without waiting for a cash refund", async () => {
  expect(config.event).toContain(OrderWorkflowEvents.RETURN_RECEIVED)
  const container = { resolve: () => ({ error: jest.fn() }) }
  await loyaltyRewards({ event: { name: OrderWorkflowEvents.RETURN_RECEIVED, data: { order_id: "order_return", return_id: "return_a" } }, container } as never)
  expect(reconcileOrderRewards).toHaveBeenCalledWith(container, "order_return")
  expect(orderIdOfPayment).not.toHaveBeenCalled()
  expect(consumeRedemptionForOrder).not.toHaveBeenCalled()
  expect(restoreRedemptionForOrder).not.toHaveBeenCalled()
})

it("keeps a failed return reversal retryable", async () => {
  jest.mocked(reconcileOrderRewards).mockRejectedValueOnce(new Error("Interrupted reversal"))
  const container = { resolve: () => ({ error: jest.fn() }) }
  await expect(loyaltyRewards({ event: { name: OrderWorkflowEvents.RETURN_RECEIVED, data: { order_id: "order_return" } }, container } as never)).rejects.toThrow("Interrupted reversal")
})


it.each(["payment.captured", "payment.refunded"])("rethrows a failed %s lookup so the event bus retries", async (name) => {
  const container = { resolve: () => ({ error: jest.fn() }) }
  jest.mocked(orderIdOfPayment).mockRejectedValueOnce(new Error("Temporary payment read failure"))
  await expect(loyaltyRewards({ event: { name, data: { id: "payment_fixture" } }, container } as never))
    .rejects.toThrow("Temporary payment read failure")
  jest.mocked(orderIdOfPayment).mockResolvedValueOnce("order_fixture")
  await loyaltyRewards({ event: { name, data: { id: "payment_fixture" } }, container } as never)
  expect(reconcileOrderRewards).toHaveBeenCalledWith(container, "order_fixture")
})
