import { orderDeliveryAttention } from "../orders"
import { retryDeliveryNotices } from "../emails"
import { sendEmail } from "../../email/send"
import { config } from "../../email/__tests__/fakes"

jest.mock("../../email/config", () => ({
  loadEmailRuntimeConfig: () => ({
    ...config(),
    staffRecipients: ["ops@example.com"],
  }),
}))
jest.mock("../../email/send", () => ({
  sendEmail: jest.fn(async () => ({ status: "sent" })),
  digest: () => "digest",
}))

function fixture() {
  const payment = {
    id: "binding_old",
    cart_id: "cart_old",
    collection_id: "paycol_old",
    enabled: false,
    needs_attention: true,
  }
  const services = {
    delivery: {
      listDeliveryPayments: async () => [payment],
      listDeliveryNotices: async () => [],
      listDeliveryHolds: async () => [],
      hold: async () => null,
      paymentBinding: async () => payment,
    },
    query: { graph: async () => ({ data: [{ cart_id: "cart_old" }] }) },
  }
  return { resolve: (key) => services[key] }
}

it("keeps staff attention visible on an older order with no scheduled window", async () => {
  expect(await orderDeliveryAttention(fixture(), "order_old")).toMatch(
    /before delivery windows|before.*enabled/,
  )
})

it("retries an idempotent staff alert even when grandfathered payment has no hold", async () => {
  await retryDeliveryNotices(fixture())
  expect(sendEmail).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      to: "ops@example.com",
      template: "delivery-staff-attention",
      idempotencyKey: "delivery-payment-attention:binding_old:digest",
      resource: { type: "cart", id: "cart_old" },
    }),
    expect.anything(),
  )
})
