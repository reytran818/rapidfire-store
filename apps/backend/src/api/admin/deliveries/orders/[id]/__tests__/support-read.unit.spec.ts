import { GET } from "../route"
import { getOrdersListWorkflow } from "@medusajs/core-flows"
import { orderDelivery, orderDeliveryAttention } from "../../../../../../lib/delivery/orders"
import { availableWindows } from "../../../../../../lib/delivery/availability"

jest.mock("@medusajs/core-flows", () => ({ getOrdersListWorkflow: jest.fn() }))
jest.mock("../../../../../../lib/delivery/orders", () => ({ orderDelivery: jest.fn(), orderDeliveryAttention: jest.fn() }))
jest.mock("../../../../../../lib/delivery/availability", () => ({ ...jest.requireActual("../../../../../../lib/delivery/availability"), availableWindows: jest.fn() }))
jest.mock("../../../../../../workflows/delivery/dispatch", () => ({ dispatchDeliveryWorkflow: jest.fn() }))
const run = jest.fn()
beforeEach(() => {
  jest.clearAllMocks()
  ;(getOrdersListWorkflow as unknown as jest.Mock).mockReturnValue({ run })
  run.mockResolvedValue({ result: { rows: [{ fulfillment_status: "shipped", shipping_address: { address_1: "PRIVATE" } }] } })
  ;(orderDelivery as jest.Mock).mockResolvedValue({ zip: "00000", cart_id: "cart_test", start: "2026-01-01T12:00:00Z", end: "2026-01-01T14:00:00Z", day: "2026-01-01", eta: "2026-01-01T13:00:00Z", needs_attention: true, attention_reason: "Arrange delivery", private_field: "PRIVATE" })
  ;(availableWindows as jest.Mock).mockResolvedValue({ windows: [{ start: "2026-01-02T12:00:00Z", end: "2026-01-02T14:00:00Z", label: "Tomorrow", day: "2026-01-02", address: "PRIVATE" }] })
  ;(orderDeliveryAttention as jest.Mock).mockResolvedValue("Payment started before delivery windows were enabled")
})
it("returns dispatch, ETA and attention through an address-free allow-list", async () => {
  const json = jest.fn()
  await GET({ scope: {}, params: { id: "order_test" } } as never, { json } as never)
  const view = json.mock.calls[0][0]
  expect(view).toMatchObject({ fulfillment_status: "shipped", needs_attention: true, delivery: { eta: "2026-01-01T13:00:00Z" }, attention_reason: "Arrange delivery" })
  expect(JSON.stringify(view)).not.toContain("PRIVATE")
  expect(view).not.toHaveProperty("zip")
  expect(view).not.toHaveProperty("cart_id")
})
it("retains pre-feature attention and delivered status even with no delivery hold", async () => {
  ;(orderDelivery as jest.Mock).mockResolvedValue(null)
  run.mockResolvedValue({ result: { rows: [{ fulfillment_status: "delivered" }] } })
  const json = jest.fn()
  await GET({ scope: {}, params: { id: "order_test" } } as never, { json } as never)
  expect(json.mock.calls[0][0]).toMatchObject({ delivery: null, fulfillment_status: "delivered", needs_attention: true, attention_reason: "Payment started before delivery windows were enabled" })
})
it("handles the workflow's unpaginated order result too", async () => {
  run.mockResolvedValue({ result: [{ fulfillment_status: "partially_shipped" }] })
  const json = jest.fn()
  await GET({ scope: {}, params: { id: "order_test" } } as never, { json } as never)
  expect(json.mock.calls[0][0].fulfillment_status).toBe("partially_shipped")
})
