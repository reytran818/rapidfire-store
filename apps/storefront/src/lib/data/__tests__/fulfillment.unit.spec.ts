// The price of a delivery follows what the cart holds: with an answer from before, the button would name a total that is not true.
jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() } } }))
jest.mock("../cookies", () => ({ getAuthHeaders: async () => ({ authorization: "Bearer t" }) }))

import { sdk } from "@lib/config"
import { calculatePriceForShippingOption, listCartShippingMethods } from "../fulfillment"

const ask = sdk.client.fetch as unknown as jest.Mock
beforeEach(() => { ask.mockReset() })

it("reads the delivery options of the cart anew every time", async () => {
  ask.mockResolvedValue({ shipping_options: [{ id: "so_1" }] })
  expect(await listCartShippingMethods("cart_1")).toEqual([{ id: "so_1" }])
  expect(ask).toHaveBeenCalledWith("/store/shipping-options", { method: "GET", query: { cart_id: "cart_1" }, headers: { authorization: "Bearer t" }, cache: "no-store" })
})

it("reads a price that has to be worked out anew every time", async () => {
  ask.mockResolvedValue({ shipping_option: { id: "so_1", amount: 7 } })
  expect(await calculatePriceForShippingOption("so_1", "cart_1")).toEqual({ id: "so_1", amount: 7 })
  expect(ask).toHaveBeenCalledWith("/store/shipping-options/so_1/calculate", expect.objectContaining({ method: "POST", body: { cart_id: "cart_1", data: undefined }, cache: "no-store" }))
})

it("answers null when a read fails, which is not the same as no delivery at all", async () => {
  ask.mockRejectedValue(new Error("timeout"))
  expect(await listCartShippingMethods("cart_1")).toBeNull()
  expect(await calculatePriceForShippingOption("so_1", "cart_1")).toBeNull()
})
