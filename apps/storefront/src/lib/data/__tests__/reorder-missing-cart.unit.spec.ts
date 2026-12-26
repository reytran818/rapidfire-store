import { reorderAction } from "../personalization"
import { leavePaidCart } from "../paid-cart"
import { reorder } from "../recommendations"
import { getCartId, setCartId } from "../cookies"

// Null after the reset below: this browser holds no cart that was paid at Main Store (`checkout-actions.unit.spec.ts` has the ones that do).
jest.mock("../paid-cart", () => ({ leavePaidCart: jest.fn() }))
jest.mock("../recommendations", () => ({ reorder: jest.fn() }))
jest.mock("../cookies", () => ({ getCartId: jest.fn(), setCartId: jest.fn(), getAuthHeaders: async () => ({ authorization: "Bearer t" }), getCacheTag: async () => "carts" }))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))

beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(getCartId).mockResolvedValue("cart_gone")
})

it("retries once without the cart when the cookie cart is gone, and points the cookie at the new cart", async () => {
  jest.mocked(reorder)
    .mockResolvedValueOnce({ ok: false, status: 404, message: "Cart not found" })
    .mockResolvedValueOnce({ ok: true, cart_id: "cart_new" } as never)
  expect(await reorderAction("order_1")).toMatchObject({ ok: true })
  expect(reorder).toHaveBeenLastCalledWith(expect.anything(), { orderId: "order_1", cartId: null })
  expect(setCartId).toHaveBeenCalledWith("cart_new")
  expect(leavePaidCart).toHaveBeenCalledTimes(1)
})

it("a missing order is reported after one retry, never looped", async () => {
  jest.mocked(reorder).mockResolvedValue({ ok: false, status: 404, message: "Order not found" })
  expect(await reorderAction("order_1")).toMatchObject({ ok: false, status: 404 })
  expect(reorder).toHaveBeenCalledTimes(2)
})

it("other refusals are not retried", async () => {
  jest.mocked(reorder).mockResolvedValue({ ok: false, status: 400, message: "No" })
  await reorderAction("order_1")
  expect(reorder).toHaveBeenCalledTimes(1)
})

it("a busy cart (409) is asked only once", async () => {
  jest.mocked(reorder).mockResolvedValue({ ok: false, status: 409, message: "Cart is busy" })
  expect(await reorderAction("order_1")).toMatchObject({ ok: false, status: 409 })
  expect(reorder).toHaveBeenCalledTimes(1)
  expect(setCartId).not.toHaveBeenCalled()
})
