import { retrieveCart, retrieveSettledCart, setBagQuantity } from "../cart"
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
  expect(await retrieveCart()).toMatchObject({ total: 30 })
  expect(sdk.client.fetch).toHaveBeenCalledWith("/store/carts/cart_test", expect.objectContaining({ cache: "no-store" }))
})

it("returns a checkout guard refusal as a structured, production-safe action result", async () => {
  const { setAddresses } = await import("../cart")
  const update = jest.fn().mockRejectedValue(Object.assign(new Error("This customer data has been removed. Please start a new bag."), { status: 400 }))
  Object.assign(sdk.store.cart, { update })
  const form = new FormData()
  form.set("shipping_address.country_code", "us")
  form.set("shipping_address.province", "CA")
  const result = await setAddresses(null, form)
  expect(result).toEqual({ ok: false, message: "This customer data has been removed. Please start a new bag." })
})

describe("setAddresses", () => {
  const post = async (fields: Record<string, string>) => {
    const { setAddresses } = await import("../cart")
    const update = jest.fn().mockResolvedValue({ cart: { id: "cart_test" } })
    Object.assign(sdk.store.cart, { update })
    const form = new FormData()
    for (const [name, value] of Object.entries(fields)) form.set(name, value)
    return { result: await setAddresses(null, form), saved: update.mock.calls[0]?.[1] }
  }
  const home = {
    email: "ana@example.com", "shipping_address.address_1": "12 Oak St", "shipping_address.address_2": "Apt 4",
    "shipping_address.city": "Los Angeles", "shipping_address.postal_code": "90001", "shipping_address.country_code": "us",
    "shipping_address.province": "California",
  }

  it("saves the apartment and one spelling of the state, for billing too", async () => {
    const { saved } = await post({ ...home, same_as_billing: "on" })
    expect(saved.shipping_address).toMatchObject({ address_1: "12 Oak St", address_2: "Apt 4", province: "CA" })
    expect(saved.billing_address).toEqual(saved.shipping_address)
  })

  it("saves a separate billing address with its own apartment", async () => {
    const { saved } = await post({ ...home, "billing_address.address_1": "9 Elm St", "billing_address.address_2": "Suite 200", "billing_address.country_code": "us", "billing_address.province": "tx" })
    expect(saved.shipping_address.address_2).toBe("Apt 4")
    expect(saved.billing_address).toMatchObject({ address_1: "9 Elm St", address_2: "Suite 200", province: "TX" })
  })

  it.each(["", "TEST"])("asks for the state instead of saving a US address with %p", async (province) => {
    const { result, saved } = await post({ ...home, "shipping_address.province": province })
    expect(result).toEqual({ ok: false, message: "Choose your state." })
    expect(saved).toBeUndefined()
  })
})

// Review cart-live-fixes-2, finding 2: the quantity action says whether the change was definitely NOT applied
// ("refused") or may have been ("unknown"). Only a refusal may roll the shown quantity back before a read.
describe("setBagQuantity outcome", () => {
  const live = { cart: { id: "cart_test", items: [{ id: "item_live", variant_id: "variant_test", quantity: 1 }] } }
  const httpError = (status: number, message = "Only 1 left") => Object.assign(new Error(message), { status })

  it("reports a definite 4xx refusal of the only write as refused, with the server's message", async () => {
    jest.mocked(sdk.client.fetch).mockResolvedValue(live)
    jest.mocked(sdk.store.cart.updateLineItem).mockRejectedValue(httpError(400))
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
