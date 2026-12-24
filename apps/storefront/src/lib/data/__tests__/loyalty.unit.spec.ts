import { getCartStoreCredit } from "../loyalty"
import { revalidateTag } from "next/cache"
import { sdk } from "@lib/config"

jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() } } }))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("../cookies", () => ({ getAuthHeaders: async () => ({}), getCacheTag: async (tag: string) => `test-${tag}` }))

it("invalidates the cart and payment-related cache after a repair on read", async () => {
  ;(sdk.client.fetch as jest.Mock).mockResolvedValue({ store_credit: { cart_repaired: true, applied_cents: 0 } })
  await getCartStoreCredit("cart_1")
  expect(revalidateTag).toHaveBeenCalledWith("test-carts")
  expect(revalidateTag).toHaveBeenCalledWith("test-fulfillment")
})

it("keeps the cache when the read made no change", async () => {
  ;(revalidateTag as jest.Mock).mockClear()
  ;(sdk.client.fetch as jest.Mock).mockResolvedValue({ store_credit: { cart_repaired: false } })
  await getCartStoreCredit("cart_1")
  expect(revalidateTag).not.toHaveBeenCalled()
})
