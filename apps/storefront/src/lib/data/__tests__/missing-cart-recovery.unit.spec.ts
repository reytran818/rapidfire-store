import { retrieveSettledCart, setBagQuantity } from "../cart"
import { sdk } from "@lib/config"
import { getCartId, setCartId } from "../cookies"
import { getRegion } from "../regions"
import { createCartSettlement } from "@lib/bag/settlement"

jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() }, store: { cart: { create: jest.fn(), createLineItem: jest.fn(), updateLineItem: jest.fn(), deleteLineItem: jest.fn(), update: jest.fn() } } } }))
jest.mock("../cookies", () => ({ getCartId: jest.fn(), setCartId: jest.fn(), getAuthHeaders: async () => ({}), getCacheTag: async () => "carts", getCacheOptions: async () => ({}) }))
jest.mock("../regions", () => ({ getRegion: jest.fn() }))
jest.mock("../locale-actions", () => ({ getLocale: jest.fn() }))
jest.mock("../affiliate", () => ({ syncCartReferral: jest.fn() }))
jest.mock("@lib/util/shopper-ip", () => ({ withShopperIp: (action: () => Promise<unknown>) => action() }))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("next/navigation", () => ({ redirect: jest.fn(), unstable_rethrow: () => undefined }))

const failure = (status?: number) => Object.assign(new Error("failed"), status ? { status } : {})
const input = { variantId: "variant_test", countryCode: "us" }

beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(getCartId).mockResolvedValue("cart_gone")
  jest.mocked(getRegion).mockResolvedValue({ id: "reg_us" } as never)
  jest.mocked(sdk.store.cart.create).mockResolvedValue({ cart: { id: "cart_new", region_id: "reg_us" } } as never)
  jest.mocked(sdk.store.cart.createLineItem).mockResolvedValue({} as never)
})

describe("retrieveSettledCart", () => {
  it("is null for a 404 only", async () => {
    jest.mocked(sdk.client.fetch).mockRejectedValueOnce(failure(404))
    expect(await retrieveSettledCart()).toBeNull()
  })
  it.each([[500], [503], [408], [409], [undefined]])("still throws for a failed read (status %s)", async (status) => {
    jest.mocked(sdk.client.fetch).mockRejectedValueOnce(failure(status))
    await expect(retrieveSettledCart()).rejects.toThrow()
  })
  it("still throws a timeout or network error", async () => {
    jest.mocked(sdk.client.fetch).mockRejectedValueOnce(Object.assign(new Error("timeout"), { name: "TimeoutError" }))
    await expect(retrieveSettledCart()).rejects.toThrow("timeout")
  })
})

describe("setBagQuantity when the cookie cart no longer exists", () => {
  it("an add with no known cart creates a new cart, replaces the cookie and adds on the first press", async () => {
    jest.mocked(sdk.client.fetch).mockRejectedValue(failure(404))
    expect(await setBagQuantity({ ...input, quantity: 1, cartId: null })).toEqual({ ok: true })
    expect(sdk.store.cart.create).toHaveBeenCalledTimes(1)
    expect(setCartId).toHaveBeenCalledWith("cart_new")
    expect(sdk.store.cart.createLineItem).toHaveBeenCalledWith("cart_new", expect.objectContaining({ variant_id: "variant_test", quantity: 1 }), {}, {})
  })
  it("a change made in a known cart that vanished sends nothing and is refused as replaced", async () => {
    jest.mocked(sdk.client.fetch).mockRejectedValue(failure(404))
    const result = await setBagQuantity({ ...input, quantity: 2, cartId: "cart_gone" })
    expect(result).toEqual({ ok: false, outcome: "refused", message: "Your cart changed. Please try again." })
    expect(sdk.store.cart.create).not.toHaveBeenCalled()
    expect(sdk.store.cart.createLineItem).not.toHaveBeenCalled()
  })
  it("removing or setting 0 never creates a cart", async () => {
    jest.mocked(sdk.client.fetch).mockRejectedValue(failure(404))
    expect(await setBagQuantity({ ...input, quantity: 0, cartId: null })).toEqual({ ok: true })
    await setBagQuantity({ ...input, quantity: 0, cartId: "cart_gone" })
    expect(sdk.store.cart.create).not.toHaveBeenCalled()
    expect(sdk.store.cart.deleteLineItem).not.toHaveBeenCalled()
  })
  it("a cart that is an order already gets no change: an add starts a new cart, and a change made in it is refused", async () => {
    const items = [{ id: "item_ordered", variant_id: "variant_test", quantity: 1 }]
    jest.mocked(sdk.client.fetch).mockResolvedValue({ cart: { id: "cart_gone", region_id: "reg_us", completed_at: "2026-12-26T01:00:00.000Z", items } })
    expect(await setBagQuantity({ ...input, quantity: 2, cartId: "cart_gone" })).toEqual({ ok: false, outcome: "refused", message: "Your cart changed. Please try again." })
    expect(sdk.store.cart.create).not.toHaveBeenCalled()
    expect(await setBagQuantity({ ...input, quantity: 1, cartId: null })).toEqual({ ok: true })
    expect(sdk.store.cart.createLineItem).toHaveBeenCalledWith("cart_new", expect.objectContaining({ variant_id: "variant_test", quantity: 1 }), {}, {})
    expect(sdk.store.cart.updateLineItem).not.toHaveBeenCalled()
  })
  it("a failed read (500) is a failure, never a new cart", async () => {
    jest.mocked(sdk.client.fetch).mockRejectedValue(failure(500))
    const result = await setBagQuantity({ ...input, quantity: 1, cartId: null })
    expect(result.ok).toBe(false)
    expect(sdk.store.cart.create).not.toHaveBeenCalled()
  })
  it("a busy cart (409) is a failure, never a new cart", async () => {
    jest.mocked(sdk.client.fetch).mockRejectedValue(failure(409))
    const result = await setBagQuantity({ ...input, quantity: 1, cartId: null })
    expect(result.ok).toBe(false)
    expect(sdk.store.cart.create).not.toHaveBeenCalled()
  })
})

describe("settlement against a missing cart", () => {
  it("settles on no cart, which ends the retry loop", async () => {
    jest.mocked(sdk.client.fetch).mockRejectedValue(failure(404))
    const settlement = createCartSettlement(() => retrieveSettledCart())
    await settlement.mutate(() => setBagQuantity({ ...input, quantity: 2, cartId: "cart_gone" }))
    expect(settlement.getSnapshot()).toMatchObject({ cart: null, unresolved: false })
    // The bag retries only while `unresolved` (bag-context), so a settled "no cart" ends the repeating reads.
    expect(settlement.getSnapshot().unresolved).toBe(false)
  })
})
