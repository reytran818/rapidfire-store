/** @jest-environment node */
import { sdk } from "@lib/config"
import { placeOrder } from "@lib/data/cart"
import { getCartId } from "@lib/data/cookies"
import { NextRequest } from "next/server"
import { GET } from "../route"

jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() } } }))
jest.mock("@lib/data/cart", () => ({ placeOrder: jest.fn(async () => ({ ok: false })) }))
jest.mock("@lib/data/cookies", () => ({ getAuthHeaders: async () => ({}), getCartId: jest.fn() }))

const open = () => GET(new NextRequest("https://shop.test/api/payment-return?cart_id=cart_1&country_code=us&payment_intent=pi_1&payment_intent_client_secret=s_1"))
beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(sdk.client.fetch).mockResolvedValue({ cart: { payment_collection: { payment_sessions: [{ data: { id: "pi_1", client_secret: "s_1" } }] } } } as never)
})

it.each([undefined, "cart_2"])("refuses a link to a cart that is not the one of this browser (%s)", async (own) => {
  jest.mocked(getCartId).mockResolvedValue(own)
  expect((await open()).headers.get("location")).toBe("https://shop.test/us/cart?error=payment_failed")
  expect(sdk.client.fetch).not.toHaveBeenCalled()
  expect(placeOrder).not.toHaveBeenCalled()
})

it("goes on with the cart of this browser", async () => {
  jest.mocked(getCartId).mockResolvedValue("cart_1")
  await open()
  expect(placeOrder).toHaveBeenCalledWith("cart_1")
})
