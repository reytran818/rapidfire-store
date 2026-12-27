import { ShopperMessage } from "@lib/util/action-result"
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
  removeCartId: jest.fn(),
  setCartId: jest.fn(),
  getHandedOverCart: jest.fn(),
  setHandedOverCart: jest.fn(),
  removeHandedOverCart: jest.fn(),
}))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("next/navigation", () => ({ redirect: jest.fn(), unstable_rethrow: () => undefined }))
jest.mock("../regions", () => ({ getRegion: jest.fn() }))
jest.mock("../locale-actions", () => ({ getLocale: jest.fn() }))
jest.mock("../affiliate", () => ({ syncCartReferral: jest.fn(async () => null) }))
jest.mock("@lib/util/shopper-ip", () => ({ getShopperIp: () => undefined, getRequestShopperIp: async () => undefined, withShopperIp: jest.fn((job: () => unknown) => job()) }))

import { sdk } from "@lib/config"
import { isActionFailure } from "@lib/util/action-failure"
import { ORDER_UNCONFIRMED } from "@lib/util/order-outcome"
import { setPaymentMethodPricing, placeOrder, submitCheckout } from "../cart"

const fetchMock = sdk.client.fetch as unknown as jest.Mock
const startMock = sdk.store.payment.initiatePaymentSession as unknown as jest.Mock
const refusal = (message: string) => Object.assign(new ShopperMessage(message), { status: 400 })
const cookies = jest.requireMock("../cookies") as Record<string, jest.Mock>

beforeEach(() => {
  fetchMock.mockReset()
  startMock.mockReset()
})

/** One press of Place order on a cart that is otherwise ready: only the payment is left to start. */
describe("the start of the payment", () => {
  const address = {
    first_name: "Ana", last_name: "Diaz", address_1: "12 Oak St", address_2: "", company: "", city: "Los Angeles",
    province: "CA", postal_code: "90001", country_code: "us", phone: "",
  }
  const cart: Record<string, unknown> = {
    id: "cart_1", currency_code: "usd", total: 20, email: "ana@example.com", shipping_address: address, billing_address: address,
    shipping_methods: [{ shipping_option_id: "so_1" }], metadata: null,
  }
  const fields: Record<string, string> = {
    email: "ana@example.com", same_as_billing: "on", shipping_option_id: "so_1", attested: "on",
    ...Object.fromEntries(Object.entries(address).map(([name, value]) => [`shipping_address.${name}`, value])),
  }
  let pricing: jest.Mock
  let collection: jest.Mock
  const start = (provider_id: string, change: Record<string, unknown> = {}) => {
    fetchMock.mockImplementation(async (url: string, init: { method: string }) => {
      if (init.method === "GET") return { cart: { ...cart, ...change } }
      if (url.endsWith("/payment-pricing")) return pricing()
      return url === "/store/payment-collections" ? collection() : {}
    })
    return submitCheckout({ cartId: "cart_1", fields: { ...fields, provider_id }, shownTotal: 20, shownGoods: "" })
  }
  // What the js-sdk throws for Medusa's lock contention: the Redis lock rejects with MedusaError CONFLICT
  // "Timed-out acquiring lock." (@medusajs/locking-redis dist/services/redis-lock.js:299) and the framework error
  // handler answers it 409 with this fixed text (@medusajs/framework dist/http/middlewares/error-handler.js:51-55).
  const contention = "The request conflicted with another request. You may retry the request with the provided Idempotency-Key."
  const lockTimeout = () => Object.assign(new Error(contention), { status: 409, statusText: "Conflict" })

  beforeEach(() => {
    cookies.getCartId.mockReset().mockResolvedValue("cart_1")
    pricing = jest.fn().mockResolvedValue({ payment_pricing: { total: 20 } })
    collection = jest.fn().mockResolvedValue({ payment_collection: { id: "paycol_1" } })
    startMock.mockImplementation(async (_cart: unknown, { provider_id }: { provider_id: string }) => ({
      payment_collection: { id: "paycol_1", payment_sessions: [{ provider_id, status: "pending", amount: 20 }] },
    }))
  })

  it("returns the backend's text when the start of the payment is refused, instead of throwing", async () => {
    startMock.mockRejectedValue(refusal("The sizes in your bag add up to more than we have of Blue Dream. Please lower a quantity or remove one, and try again."))
    expect(await start("pp_crypto_default")).toMatchObject({ ok: false, outcome: "stopped", message: expect.stringContaining("Blue Dream") })
  })

  it("returns the refusal of the pricing step too and does not start a session", async () => {
    // Exercise the SDK's lossy HTTP conversion and the server-only refusal marker.
    const { sdk: real } = jest.requireActual<typeof import("@lib/config")>("@lib/config")
    const message = "Your crypto payment is being confirmed; changes are locked."
    const transport = jest.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
      const marker = new Headers(init?.headers).get("x-rf-refusal")
      return Response.json({ code: "shopper_refusal", message: marker + message }, { status: 400 })
    })
    try {
      pricing.mockImplementation(() => real.client.fetch("/store/carts/cart_1/payment-pricing", { method: "POST" }))
      expect(await start("pp_crypto_default")).toMatchObject({ ok: false, message })
      expect(startMock).not.toHaveBeenCalled()
    } finally {
      transport.mockRestore()
    }
  })

  describe("on a cart with no payment collection yet (QA 2026-12-08)", () => {
    it("retries the collection creation after a lock timeout and starts the session on the first press", async () => {
      jest.useFakeTimers({ advanceTimers: true })
      collection.mockRejectedValueOnce(lockTimeout())
      const result = await start("pp_crypto_default")
      jest.useRealTimers()
      expect(result).toEqual({ ok: true })
      expect(collection).toHaveBeenCalledTimes(2)
      expect(startMock).toHaveBeenCalledWith(
        expect.objectContaining({ id: "cart_1", payment_collection: { id: "paycol_1" } }),
        { provider_id: "pp_crypto_default" },
        {},
        {}
      )
    })

    it("does not retry a refusal of the collection, and reports it", async () => {
      collection.mockRejectedValue(refusal("This cart is already completed"))
      expect(await start("pp_crypto_default")).toMatchObject({ ok: false, message: expect.stringContaining("completed") })
      expect(collection).toHaveBeenCalledTimes(1)
      expect(startMock).not.toHaveBeenCalled()
    })

    it("gives up after three busy answers, with the plain message", async () => {
      jest.useFakeTimers({ advanceTimers: true })
      collection.mockRejectedValue(lockTimeout())
      const result = await start("pp_crypto_default")
      jest.useRealTimers()
      expect(result).toMatchObject({ ok: false, message: "We could not save your details. Check your connection and try again." })
      expect(collection).toHaveBeenCalledTimes(3)
    })

    // Review round 1, finding 3: only that exact contention answer is retried. Everything else is reported at once.
    it.each([
      ["a 400 refusal that mentions a lock", "Cart is locked", 400],
      ["the crypto cart lock", "Your crypto payment is being confirmed; changes are locked.", 400],
      ["a 409 that is not lock contention", "Cart is already being completed", 409],
      ["a 5xx without the lock signature", "An unknown error occurred.", 500],
      ["the contention text with another status", contention, 500],
      ["a network failure", "fetch failed", undefined],
    ])("does not retry %s", async (_label, message, status) => {
      collection.mockRejectedValue(Object.assign(new Error(message), { status }))
      expect(await start("pp_crypto_default")).toMatchObject({ ok: false })
      expect(collection).toHaveBeenCalledTimes(1)
      expect(startMock).not.toHaveBeenCalled()
    })

    it("uses the collection the cart already has without creating one", async () => {
      await start("pp_crypto_default", { payment_collection: { id: "paycol_9" } })
      expect(collection).not.toHaveBeenCalled()
      expect(startMock).toHaveBeenCalledTimes(1)
    })
  })
})

describe("setPaymentMethodPricing", () => {
  it("returns the refusal text, and the new total on success", async () => {
    fetchMock.mockRejectedValueOnce(refusal("choose your payment method again"))
    expect(await setPaymentMethodPricing("cart_1", "pp_cashapp_default")).toEqual({ ok: false, message: expect.stringContaining("hoose your payment method again") })
    fetchMock.mockResolvedValueOnce({ payment_pricing: { total: 20 } })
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
      await expect(placeOrder("cart_1")).resolves.toEqual({ ok: false, outcome: "refused", message: "We couldn’t place your order. Review your cart before trying again." })
    }
  )
})

describe("placeOrder outcomes", () => {
  const complete = () => sdk.store.cart.complete as unknown as jest.Mock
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
