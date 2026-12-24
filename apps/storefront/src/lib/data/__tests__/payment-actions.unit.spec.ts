// The payment-start server actions RETURN a refusal instead of throwing it: Next redacts the text of a thrown server
// action error in production, so the shopper would never see why the bag was refused (tech-debt 26).
jest.mock("@lib/config", () => ({
  sdk: { client: { fetch: jest.fn() }, store: { payment: { initiatePaymentSession: jest.fn() }, cart: { complete: jest.fn() } } },
}))
jest.mock("../cookies", () => ({
  getAuthHeaders: jest.fn(async () => ({})),
  getCacheOptions: jest.fn(async () => ({})),
  getCacheTag: jest.fn(async () => "carts"),
  getCartId: jest.fn(),
  getAgeVerifiedCartId: jest.fn(),
  removeAgeVerifiedCartId: jest.fn(),
  removeCartId: jest.fn(),
  setAgeVerifiedCartId: jest.fn(),
  setCartId: jest.fn(),
}))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("next/navigation", () => ({ redirect: jest.fn(), unstable_rethrow: () => undefined }))
jest.mock("../regions", () => ({ getRegion: jest.fn() }))
jest.mock("../locale-actions", () => ({ getLocale: jest.fn() }))
jest.mock("../affiliate", () => ({ syncCartReferral: jest.fn(async () => null) }))
jest.mock("@lib/util/shopper-ip", () => ({ withShopperIp: jest.fn((job: () => unknown) => job()) }))

import { sdk } from "@lib/config"
import { isActionFailure } from "@lib/util/action-failure"
import { ORDER_UNCONFIRMED } from "@lib/util/order-outcome"
import { initiatePaymentSession, setPaymentMethodPricing, placeOrder } from "../cart"

const fetchMock = sdk.client.fetch as unknown as jest.Mock
const startMock = sdk.store.payment.initiatePaymentSession as unknown as jest.Mock
const refusal = (message: string) => Object.assign(new Error(message), { message, status: 400 })
const cart = { id: "cart_1" } as never

beforeEach(() => {
  fetchMock.mockReset()
  startMock.mockReset()
})

describe("initiatePaymentSession", () => {
  it("returns the backend's text when the start of the payment is refused, instead of throwing", async () => {
    fetchMock.mockResolvedValue({})
    startMock.mockRejectedValue(refusal("The sizes in your bag add up to more than we have of Blue Dream. Please lower a quantity or remove one, and try again."))
    const result = await initiatePaymentSession(cart, { provider_id: "pp_octopay_native" })
    expect(isActionFailure(result)).toBe(true)
    expect((result as { message: string }).message).toContain("Blue Dream")
  })

  it("returns the refusal of the pricing step too and does not start a session", async () => {
    fetchMock.mockRejectedValue(refusal("Your crypto payment is being confirmed; changes are locked."))
    const result = await initiatePaymentSession(cart, { provider_id: "pp_crypto_default" })
    expect(result).toEqual({ ok: false, message: expect.stringContaining("changes are locked") })
    expect(startMock).not.toHaveBeenCalled()
  })

  it("returns the session on success", async () => {
    fetchMock.mockResolvedValue({})
    startMock.mockResolvedValue({ payment_collection: { id: "paycol_1" } })
    const result = await initiatePaymentSession(cart, { provider_id: "pp_cashapp_default" })
    expect(isActionFailure(result)).toBe(false)
    expect(result).toEqual({ ok: true, data: undefined })
  })
})

describe("initiatePaymentSession on a cart with no payment collection yet (QA 2026-12-08)", () => {
  // What the js-sdk throws for Medusa's lock contention: the Redis lock rejects with MedusaError CONFLICT
  // "Timed-out acquiring lock." (@medusajs/locking-redis dist/services/redis-lock.js:299) and the framework error
  // handler answers it 409 with this fixed text (@medusajs/framework dist/http/middlewares/error-handler.js:51-55).
  const lockTimeout = () =>
    Object.assign(
      new Error("The request conflicted with another request. You may retry the request with the provided Idempotency-Key."),
      { status: 409, statusText: "Conflict" }
    )
  const collectionCalls = () => fetchMock.mock.calls.filter(([url]) => url === "/store/payment-collections")

  it("retries the collection creation after a lock timeout and starts the session on the first click", async () => {
    jest.useFakeTimers({ advanceTimers: true })
    fetchMock
      .mockResolvedValueOnce({}) // payment pricing
      .mockRejectedValueOnce(lockTimeout()) // collection: cart lock still held
      .mockResolvedValueOnce({ payment_collection: { id: "paycol_1" } })
    startMock.mockResolvedValue({ payment_collection: { id: "paycol_1" } })
    const result = await initiatePaymentSession(cart, { provider_id: "pp_system_default" })
    jest.useRealTimers()
    expect(result).toEqual({ ok: true, data: undefined })
    expect(fetchMock.mock.calls.filter(([url]) => url === "/store/payment-collections")).toHaveLength(2)
    expect(startMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cart_1", payment_collection: { id: "paycol_1" } }),
      { provider_id: "pp_system_default" },
      {},
      {}
    )
  })

  it("does not retry a refusal of the collection, and reports it", async () => {
    fetchMock.mockResolvedValueOnce({}).mockRejectedValueOnce(refusal("Cart cart_1 is completed"))
    const result = await initiatePaymentSession(cart, { provider_id: "pp_system_default" })
    expect(result).toEqual({ ok: false, message: expect.stringContaining("completed") })
    expect(fetchMock.mock.calls.filter(([url]) => url === "/store/payment-collections")).toHaveLength(1)
    expect(startMock).not.toHaveBeenCalled()
  })

  it("gives up after three busy answers, with the plain message", async () => {
    jest.useFakeTimers({ advanceTimers: true })
    fetchMock.mockResolvedValueOnce({}).mockRejectedValue(lockTimeout())
    const result = await initiatePaymentSession(cart, { provider_id: "pp_system_default" })
    jest.useRealTimers()
    expect(result).toEqual({ ok: false, message: "We could not start that payment method. Please try again." })
    expect(fetchMock.mock.calls.filter(([url]) => url === "/store/payment-collections")).toHaveLength(3)
  })

  // Review round 1, finding 3: only that exact contention answer is retried. Everything else is reported at once.
  it.each([
    ["a 400 refusal that mentions a lock", Object.assign(new Error("Cart is locked"), { status: 400 })],
    [
      "the crypto cart lock",
      Object.assign(new Error("Your crypto payment is being confirmed; changes are locked."), { status: 400 }),
    ],
    ["a 409 that is not lock contention", Object.assign(new Error("Cart is already being completed"), { status: 409 })],
    ["a 5xx without the lock signature", Object.assign(new Error("An unknown error occurred."), { status: 500 })],
    [
      "the contention text with another status",
      Object.assign(
        new Error("The request conflicted with another request. You may retry the request with the provided Idempotency-Key."),
        { status: 500 }
      ),
    ],
    ["a network failure", new Error("fetch failed")],
  ])("does not retry %s", async (_label, error) => {
    fetchMock.mockResolvedValueOnce({}).mockRejectedValueOnce(error)
    const result = await initiatePaymentSession(cart, { provider_id: "pp_system_default" })
    expect(result.ok).toBe(false)
    expect(collectionCalls()).toHaveLength(1)
    expect(startMock).not.toHaveBeenCalled()
  })

  it("keeps the crypto cart lock message for the shopper", async () => {
    fetchMock
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(Object.assign(new Error("Your crypto payment is being confirmed; changes are locked."), { status: 400 }))
    const result = await initiatePaymentSession(cart, { provider_id: "pp_system_default" })
    expect(result).toEqual({ ok: false, message: expect.stringContaining("being confirmed") })
  })

  it("uses the collection the cart already has without creating one", async () => {
    fetchMock.mockResolvedValue({})
    startMock.mockResolvedValue({})
    await initiatePaymentSession({ id: "cart_1", payment_collection: { id: "paycol_9" } } as never, { provider_id: "pp_system_default" })
    expect(fetchMock.mock.calls.filter(([url]) => url === "/store/payment-collections")).toHaveLength(0)
  })
})

describe("setPaymentMethodPricing", () => {
  it("returns the refusal text and succeeds with nothing to report", async () => {
    fetchMock.mockRejectedValueOnce(refusal("choose your payment method again"))
    expect(await setPaymentMethodPricing("cart_1", "pp_cashapp_default")).toEqual({ ok: false, message: expect.stringContaining("hoose your payment method again") })
    fetchMock.mockResolvedValueOnce({})
    expect(await setPaymentMethodPricing("cart_1", "pp_cashapp_default")).toEqual({ ok: true, data: undefined })
  })
})

describe("isActionFailure", () => {
  it("accepts only the failure shape", () => {
    expect(isActionFailure({ ok: false, message: "x" })).toBe(true)
    for (const value of [null, undefined, {}, { ok: true }, { ok: false }, { payment_collection: {} }]) expect(isActionFailure(value)).toBe(false)
  })
})

describe("placeOrder completion-result errors", () => {
  it.each(["Internal workflow failed: private detail", "You must verify your age", "", undefined])(
    "does not trust a result error without a refusal status: %s", async (message) => {
      const complete = sdk.store.cart.complete as unknown as jest.Mock
      complete.mockResolvedValue({ type: "cart", cart: { id: "cart_1" }, error: { message } })
      await expect(placeOrder("cart_1")).resolves.toEqual({ ok: false, outcome: "refused", message: "Could not place the order" })
    }
  )
})

describe("placeOrder outcomes", () => {
  const complete = () => sdk.store.cart.complete as unknown as jest.Mock
  const cookies = jest.requireMock("../cookies") as Record<string, jest.Mock>
  const { redirect } = jest.requireMock("next/navigation") as { redirect: jest.Mock }
  const unknown = { ok: false, outcome: "unknown", message: ORDER_UNCONFIRMED }

  beforeEach(() => {
    complete().mockReset()
    redirect.mockReset()
    cookies.removeCartId.mockReset()
    cookies.getCartId.mockReset()
  })

  it.each([
    ["a lost backend response", Object.assign(new TypeError("fetch failed"), {})],
    ["a proxy timeout", Object.assign(new Error("Gateway Timeout"), { status: 504 })],
    ["a server error", Object.assign(new Error("Internal"), { status: 500 })],
    ["another completion still running", Object.assign(new Error("Cart is already being completed by another request"), { status: 409 })],
    ["a request timeout", Object.assign(new Error("Request Timeout"), { status: 408 })],
  ])("calls %s an unknown outcome, never a refusal", async (_name, error) => {
    complete().mockRejectedValue(error)
    await expect(placeOrder("cart_1")).resolves.toEqual(unknown)
    expect(cookies.removeCartId).not.toHaveBeenCalled()
  })

  it("returns a backend refusal as refused with its text", async () => {
    complete().mockRejectedValue(refusal("You must be 21 or older to order."))
    await expect(placeOrder("cart_1")).resolves.toEqual({ ok: false, outcome: "refused", message: "You must be 21 or older to order." })
  })

  it("marks a completion-result error as refused", async () => {
    complete().mockResolvedValue({ type: "cart", cart: { id: "cart_1" }, error: { message: "x" } })
    await expect(placeOrder("cart_1")).resolves.toMatchObject({ ok: false, outcome: "refused" })
  })

  it("completes the cart it is given after the cart cookie is gone, and a replay redirects to the same order", async () => {
    // The first attempt deleted the cookie before its answer was lost; the retry still names the original cart.
    cookies.getCartId.mockResolvedValue(undefined)
    complete().mockResolvedValue({ type: "order", order: { id: "order_1", shipping_address: { country_code: "US" } } })
    await placeOrder("cart_1")
    expect(complete()).toHaveBeenCalledWith("cart_1", {}, expect.anything())
    expect(redirect).toHaveBeenCalledWith("/us/order/order_1/confirmed")
  })
})
