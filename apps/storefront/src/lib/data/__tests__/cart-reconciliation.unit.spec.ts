import { readCartOrMissing, retrieveSettledCart, setBagQuantity } from "../cart"
import { ShopperMessage } from "@lib/util/action-result"
import { sdk } from "@lib/config"
import { getCartId } from "../cookies"

jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() }, store: { cart: { createLineItem: jest.fn(), updateLineItem: jest.fn(), deleteLineItem: jest.fn() } } } }))
jest.mock("../cookies", () => ({ getCartId: jest.fn(), getAuthHeaders: async () => ({}), getCacheTag: async () => "carts", getCacheOptions: async () => ({}) }))
jest.mock("../regions", () => ({ getRegion: jest.fn() }))
jest.mock("../locale-actions", () => ({ getLocale: jest.fn() }))
jest.mock("../affiliate", () => ({ syncCartReferral: jest.fn() }))
jest.mock("@lib/util/shopper-ip", () => ({ withShopperIp: (action: () => Promise<unknown>) => action() }))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("next/navigation", () => ({ redirect: jest.fn(), unstable_rethrow: () => undefined }))

beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(getCartId).mockResolvedValue("cart_test")
  jest.mocked(sdk.store.cart.updateLineItem).mockResolvedValue({} as never)
  jest.mocked(sdk.store.cart.deleteLineItem).mockResolvedValue({} as never)
})
it("reads without caching and preserves read failures as unknown outcomes", async () => {
  jest.mocked(sdk.client.fetch).mockResolvedValueOnce({ cart: { id: "cart_test", total: 30 } })
  expect(await retrieveSettledCart()).toMatchObject({ total: 30 })
  expect(sdk.client.fetch).toHaveBeenCalledWith("/store/carts/cart_test", expect.objectContaining({ cache: "no-store" }))
  jest.mocked(sdk.client.fetch).mockRejectedValueOnce(new Error("Offline"))
  await expect(retrieveSettledCart()).rejects.toThrow("Offline")
  jest.mocked(getCartId).mockResolvedValue(null as never)
  expect(await retrieveSettledCart()).toBeNull()
})
it.each([null, "item_deleted"])("uses the live line rather than stale client id %s after an unknown add or remove", async (lineId) => {
  jest.mocked(sdk.client.fetch).mockResolvedValue({ cart: { id: "cart_test", items: [{ id: "item_live", variant_id: "variant_test", quantity: 1 }] } })
  expect(await setBagQuantity({ variantId: "variant_test", quantity: 2, countryCode: "us", lineId })).toEqual({ ok: true })
  expect(sdk.store.cart.updateLineItem).toHaveBeenCalledWith("cart_test", "item_live", { quantity: 2 }, {}, {})
  expect(sdk.store.cart.createLineItem).not.toHaveBeenCalled()
})
it("lets inventory decide an ordinary increase above a stale page hint without a stock read", async () => {
  jest.mocked(sdk.client.fetch).mockResolvedValueOnce({ cart: { id: "cart_test", items: [
    { id: "item_live", product_id: "product_test", variant_id: "variant_test", quantity: 1 },
  ] } })
  expect(await setBagQuantity({ variantId: "variant_test", quantity: 2, countryCode: "us", stock: 1 })).toEqual({ ok: true })
  expect(sdk.client.fetch).toHaveBeenCalledTimes(1)
  expect(sdk.store.cart.updateLineItem).toHaveBeenCalledTimes(1)
})

it("never updates or deletes a bundle line through variant quantity controls", async () => {
  jest.mocked(sdk.client.fetch).mockResolvedValue({ cart: { id: "cart_test", items: [
    { id: "item_bundle", variant_id: "variant_test", quantity: 2, metadata: { bundle: { instance_id: "bundle_test" } } },
    { id: "item_live", variant_id: "variant_test", quantity: 1 },
  ] } })
  await setBagQuantity({ variantId: "variant_test", quantity: 0, countryCode: "us", lineId: "item_bundle" })
  expect(sdk.store.cart.deleteLineItem).toHaveBeenCalledWith("cart_test", "item_live", {}, {})
  expect(sdk.store.cart.updateLineItem).not.toHaveBeenCalled()
})

it("recovers duplicate ordinary lines as one absolute quantity while preserving bundle members", async () => {
  jest.mocked(sdk.client.fetch).mockResolvedValue({ cart: { id: "cart_test", items: [
    { id: "item_live", variant_id: "variant_test", quantity: 1 },
    { id: "item_duplicate", variant_id: "variant_test", quantity: 1 },
    { id: "item_bundle", variant_id: "variant_test", quantity: 2, metadata: { bundle: { instance_id: "bundle_test" } } },
  ] } })
  await setBagQuantity({ variantId: "variant_test", quantity: 2, countryCode: "us" })
  expect(sdk.store.cart.updateLineItem).toHaveBeenCalledWith("cart_test", "item_live", { quantity: 2 }, {}, {})
  expect(sdk.store.cart.deleteLineItem).toHaveBeenCalledTimes(1)
  expect(sdk.store.cart.deleteLineItem).toHaveBeenCalledWith("cart_test", "item_duplicate", {}, {})
})

it("never serves a cached layout cart after a mutation whose response was lost", async () => {
  jest.mocked(sdk.client.fetch).mockResolvedValue({ cart: { id: "cart_test", total: 30 } })
  expect(await readCartOrMissing()).toMatchObject({ total: 30 })
  expect(sdk.client.fetch).toHaveBeenCalledWith("/store/carts/cart_test", expect.objectContaining({ cache: "no-store" }))
})

// A press on "Place order" that was refused leaves a payment open on the cart. A Cash App one holds the cashtag and the link to pay,
// which a shopper gets on the page of an order.
it("hands no open payment to a browser", async () => {
  const data = { cashtag: "$RapidFire", pay_url: "https://cash.app/$RapidFire/30.00" }
  jest.mocked(sdk.client.fetch).mockResolvedValue({ cart: { id: "cart_test", total: 30, payment_collection: { id: "paycol_1", payment_sessions: [{ data }] } } })
  for (const read of [readCartOrMissing, retrieveSettledCart]) {
    const cart = await read()
    expect(cart).toMatchObject({ id: "cart_test", total: 30 })
    expect(JSON.stringify(cart)).not.toMatch(/paycol_1|RapidFire/)
  }
})

it("counts a cart that is an order already as none, and still tells the cart page that it is one", async () => {
  jest.mocked(sdk.client.fetch).mockResolvedValue({ cart: { id: "cart_test", completed_at: "2026-12-26T01:00:00.000Z" } })
  expect(await retrieveSettledCart()).toBeNull()
  expect(await readCartOrMissing()).toMatchObject({ id: "cart_test", completed_at: "2026-12-26T01:00:00.000Z" })
})

// Review cart-live-fixes-2, finding 2: the quantity action says whether the change was definitely NOT applied
// ("refused") or may have been ("unknown"). Only a refusal may roll the shown quantity back before a read.
describe("setBagQuantity outcome", () => {
  const live = { cart: { id: "cart_test", items: [{ id: "item_live", variant_id: "variant_test", quantity: 1 }] } }
  const httpError = (status: number, message = "Only 1 left") => Object.assign(new Error(message), { status })

  it("keeps the refusal outcome but hides an unreviewed cart error", async () => {
    jest.mocked(sdk.client.fetch).mockResolvedValue(live)
    jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValue(httpError(400, "private"))
    expect(await setBagQuantity({ variantId: "variant_test", quantity: 2, countryCode: "us" }))
      .toEqual({ ok: false, outcome: "refused", message: "We couldn’t confirm the change. Check your cart before trying again." })
  })

  it("reports a definite refusal of the only write with the reviewed message", async () => {
    jest.mocked(sdk.client.fetch).mockResolvedValue(live)
    jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValue(Object.assign(new ShopperMessage("Only 1 left"), { status: 400 }))
    expect(await setBagQuantity({ variantId: "variant_test", quantity: 2, countryCode: "us" }))
      .toEqual({ ok: false, outcome: "refused", message: "Only 1 left" })
  })

  it.each([500, 502, 503, 504, 408, 409])("reports a %s answer to the write as unknown (it may have committed)", async (status) => {
    jest.mocked(sdk.client.fetch).mockResolvedValue(live)
    jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValue(httpError(status, "upstream timeout"))
    const result = await setBagQuantity({ variantId: "variant_test", quantity: 2, countryCode: "us" })
    expect(result).toMatchObject({ ok: false, outcome: "unknown" })
  })

  it("reports a lost backend response (network error, no status) to the write as unknown", async () => {
    jest.mocked(sdk.client.fetch).mockResolvedValue(live)
    jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValue(new TypeError("fetch failed"))
    expect(await setBagQuantity({ variantId: "variant_test", quantity: 2, countryCode: "us" }))
      .toMatchObject({ ok: false, outcome: "unknown" })
  })

  it("reports a refusal AFTER an earlier write of the same change committed as unknown", async () => {
    jest.mocked(sdk.client.fetch).mockResolvedValue({ cart: { id: "cart_test", items: [
      { id: "item_live", variant_id: "variant_test", quantity: 1 },
      { id: "item_duplicate", variant_id: "variant_test", quantity: 1 },
    ] } })
    jest.mocked(sdk.store.cart.deleteLineItem).mockRejectedValue(httpError(400, "No"))
    expect(await setBagQuantity({ variantId: "variant_test", quantity: 3, countryCode: "us" }))
      .toMatchObject({ ok: false, outcome: "unknown" })
  })

  it("reports a failure before any write was sent as refused (nothing changed)", async () => {
    jest.mocked(sdk.client.fetch).mockRejectedValue(httpError(503, "down"))
    expect(await setBagQuantity({ variantId: "variant_test", quantity: 2, countryCode: "us" }))
      .toMatchObject({ ok: false, outcome: "refused" })
    expect(sdk.store.cart.updateLineItem).not.toHaveBeenCalled()
  })
})

// Review cart-live-fixes-5: a quantity change names the cart it was made in. When the cookie now names another cart
// (or none), nothing is read or written: the change would otherwise land in the wrong cart.
it.each([["cart_test"], [undefined]])("refuses a change made in another cart without sending it (cookie %s)", async (cookie) => {
  jest.mocked(getCartId).mockResolvedValue(cookie as never)
  const result = await setBagQuantity({ variantId: "variant_test", quantity: 3, countryCode: "us", cartId: "cart_old" })
  expect(result).toEqual({ ok: false, outcome: "refused", message: "Your cart changed. Please try again." })
  expect(sdk.client.fetch).not.toHaveBeenCalled()
  expect(sdk.store.cart.updateLineItem).not.toHaveBeenCalled()
  expect(sdk.store.cart.deleteLineItem).not.toHaveBeenCalled()
  expect(sdk.store.cart.createLineItem).not.toHaveBeenCalled()
})
it("writes a change made in the current cart to that cart", async () => {
  jest.mocked(sdk.client.fetch).mockResolvedValue({ cart: { id: "cart_test", items: [{ id: "item_live", variant_id: "variant_test", quantity: 1 }] } })
  expect(await setBagQuantity({ variantId: "variant_test", quantity: 0, countryCode: "us", cartId: "cart_test" })).toEqual({ ok: true })
  expect(sdk.store.cart.deleteLineItem).toHaveBeenCalledWith("cart_test", "item_live", {}, {})
})
