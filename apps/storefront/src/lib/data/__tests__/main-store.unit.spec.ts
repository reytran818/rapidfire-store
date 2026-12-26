jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() } } }))
jest.mock("../cookies", () => ({ getAuthHeaders: async () => ({ authorization: "Bearer t" }), getCartId: jest.fn(), getHandedOverCart: jest.fn() }))
jest.mock("next/navigation", () => ({ unstable_rethrow: () => undefined }))

import { sdk } from "@lib/config"
import { getCartId, getHandedOverCart } from "../cookies"
import { handOverState, mainStoreJoined, isSignedOut, paidOnMainStore } from "../main-store"

const ask = sdk.client.fetch as unknown as jest.Mock
const failure = (status?: number) => Object.assign(new Error("no"), { status })

describe("whether this store is joined to its main store", () => {
  it("is asked for this cart and never taken from a cache: the owner can join the store, or end that, at any time", async () => {
    ask.mockResolvedValueOnce({ forward: { supported: true } })
    expect(await mainStoreJoined("cart_1")).toBe(true)
    expect(ask).toHaveBeenCalledWith("/store/octocart/config", { query: { cart_id: "cart_1" }, headers: { authorization: "Bearer t" }, cache: "no-store" })
  })

  it.each([
    ["false for a sub-store that is not joined", { forward: { supported: false } }, false],
    ["false for a sub-store that does not say so", { forward: {} }, false],
    ["false for a sub-store that says nothing", { forward: null }, false],
    ["null for a store with the plugin that is no sub-store", { provider: "pp_octopay_native" }, null],
  ])("is %s", async (_name, config, joined) => {
    ask.mockResolvedValueOnce(config)
    expect(await mainStoreJoined("cart_1")).toBe(joined)
  })

  it("is null without the plugin, and undefined without an answer", async () => {
    ask.mockRejectedValueOnce(failure(404))
    expect(await mainStoreJoined("cart_1")).toBeNull()
    for (const lost of [failure(), failure(429), failure(500), failure(503)]) {
      ask.mockRejectedValueOnce(lost)
      expect(await mainStoreJoined("cart_1")).toBeUndefined()
    }
  })
})

describe("how a payment on the main store stands", () => {
  it.each([
    ["what the plugin says", { state: "pending" }, "pending"],
    ["unknown when it says something new", { state: "refunding" }, null],
    ["unknown when it says nothing", {}, null],
  ])("is %s", async (_name, answer, state) => {
    ask.mockResolvedValueOnce(answer)
    expect(await handOverState("cart_1")).toBe(state)
  })

  // A refusal is an answer, silence is none: whoever may have paid must not be told that there is nothing.
  it.each([[409, "refused"], [404, "absent"], [400, null], [408, null], [429, null], [500, null], [503, null], [undefined, null]])("after %p is %p", async (status, state) => {
    ask.mockRejectedValueOnce(failure(status))
    expect(await handOverState("cart_1")).toBe(state)
  })

  // Every question of a signed-in customer waits for the one before it, for ten seconds at most. This is Medusa's text for a wait that was too long.
  it("is unknown when another request of the same customer is still running: that is no refusal", async () => {
    const busy = "The request conflicted with another request. You may retry the request with the provided Idempotency-Key."
    ask.mockRejectedValueOnce(Object.assign(new Error(busy), { status: 409 }))
    expect(await handOverState("cart_1")).toBeNull()
  })
})

describe("whether nobody is signed in", () => {
  it("is asked at the backend itself: the cookie stays for days after a sign-in ran out", async () => {
    ask.mockReset().mockRejectedValueOnce(failure(401)).mockResolvedValueOnce({ customer: { id: "cus_1" } })
    expect(await isSignedOut()).toBe(true)
    expect(ask).toHaveBeenCalledWith("/store/customers/me", {
      query: { fields: "id" }, headers: { authorization: "Bearer t" }, cache: "no-store", signal: expect.any(AbortSignal),
    })
    expect(await isSignedOut()).toBe(false)
  })

  it.each([429, 500, undefined])("is not said without an answer (%p)", async (status) => {
    ask.mockRejectedValueOnce(failure(status))
    expect(await isSignedOut()).toBe(false)
  })
})

describe("whether the cart that a page is about to show was paid on the main store", () => {
  beforeEach(() => {
    ask.mockReset().mockResolvedValue({ state: "paid" })
    jest.mocked(getCartId).mockResolvedValue("cart_1")
    jest.mocked(getHandedOverCart).mockResolvedValue({ id: "cart_1", account: false, lines: undefined })
  })

  it("is asked for a cart that this browser handed over, and for no other", async () => {
    expect(await paidOnMainStore()).toBe(true)
    expect(ask).toHaveBeenCalledWith("/store/forward-checkout/status", expect.objectContaining({ body: { cart_id: "cart_1" } }))
    ask.mockClear()
    jest.mocked(getCartId).mockResolvedValue("cart_2")
    expect(await paidOnMainStore()).toBe(false)
    jest.mocked(getHandedOverCart).mockResolvedValue(undefined)
    expect(await paidOnMainStore()).toBe(false)
    expect(ask).not.toHaveBeenCalled()
  })

  it.each(["pending", "failed", "none"])("is denied by %p", async (state) => {
    ask.mockResolvedValue({ state })
    expect(await paidOnMainStore()).toBe(false)
  })

  it("is denied by a refusal, and by a backend without the plugin", async () => {
    for (const status of [409, 404]) {
      ask.mockRejectedValueOnce(failure(status))
      expect(await paidOnMainStore()).toBe(false)
    }
  })

  it("does not hold the page back for long, and is open without an answer: it may be paid", async () => {
    ask.mockResolvedValueOnce({ state: "something new" })
    expect(await paidOnMainStore()).toBeNull()
    const over = AbortSignal.abort()
    const timeout = jest.spyOn(AbortSignal, "timeout").mockReturnValue(over)
    ask.mockRejectedValue(over.reason)
    expect(await paidOnMainStore()).toBeNull()
    expect(timeout).toHaveBeenCalledWith(2000)
    expect(ask.mock.calls[1][1].signal).toBe(over)
    timeout.mockRestore()
  })
})
