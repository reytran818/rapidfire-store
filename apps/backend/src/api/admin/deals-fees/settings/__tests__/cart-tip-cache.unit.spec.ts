import { POST } from "../route"
import { clearTipPools } from "../../../../../lib/pricing-rules/cart-tip-read"
import { syncFirstOrderPromotion } from "../../../../../lib/pricing-rules/first-order-promotion"

jest.mock("../../../../../lib/pricing-rules/first-order-promotion", () => ({ syncFirstOrderPromotion: jest.fn(async () => ({ id: "promo_1", status: "active" })) }))
jest.mock("../../../../../lib/pricing-rules/cart-tip-read", () => ({ clearTipPools: jest.fn() }))

it("a saved rule makes the cart tip ask again whether an automatic promotion runs, after the promotion changed", async () => {
  const scope = { resolve: () => ({ saveSettings: async (body: object) => body }) }
  await POST({ scope, body: { first_order_free_shipping_enabled: true } } as never, { json: () => undefined } as never)
  expect(clearTipPools).toHaveBeenCalledTimes(1)
  expect(jest.mocked(syncFirstOrderPromotion).mock.invocationCallOrder[0]).toBeLessThan(jest.mocked(clearTipPools).mock.invocationCallOrder[0])
})
