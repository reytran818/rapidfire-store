import { getOrSetCart, placeOrder, readCartOrMissing } from "../cart"
import { sdk } from "@lib/config"
import { getCartId, setCartId } from "../cookies"
import { getRegion } from "../regions"
import { redirect } from "next/navigation"
import { syncCartReferral } from "../affiliate"

jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() }, store: { cart: { create: jest.fn(), update: jest.fn(), complete: jest.fn() } } } }))
jest.mock("../cookies", () => ({ getCartId: jest.fn(), setCartId: jest.fn(), getAuthHeaders: async () => ({}), getCacheTag: async () => "carts", getCacheOptions: async () => ({}) }))
jest.mock("../regions", () => ({ getRegion: jest.fn() }))
jest.mock("../locale-actions", () => ({ getLocale: jest.fn() }))
jest.mock("../affiliate", () => ({ syncCartReferral: jest.fn() }))
jest.mock("@lib/util/shopper-ip", () => ({ withShopperIp: (action: () => Promise<unknown>) => action() }))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("next/navigation", () => ({ redirect: jest.fn() }))

const failure = (status?: number) => Object.assign(new Error("failed"), status ? { status } : {})

beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(getCartId).mockResolvedValue("cart_existing")
  jest.mocked(getRegion).mockResolvedValue({ id: "reg_us" } as never)
  jest.mocked(sdk.store.cart.create).mockResolvedValue({ cart: { id: "cart_new", region_id: "reg_us" } } as never)
})

describe("a failed cart read never replaces the shopper's cart", () => {
  it.each([undefined, 500, 503])("an add after a failed read (status %s) refuses instead of starting an empty cart", async (status) => {
    jest.mocked(sdk.client.fetch).mockRejectedValue(failure(status))
    await expect(getOrSetCart("us")).rejects.toThrow()
    expect(sdk.store.cart.create).not.toHaveBeenCalled()
    expect(setCartId).not.toHaveBeenCalled()
  })

  it("a cart the backend no longer has (404) is replaced by a new one", async () => {
    jest.mocked(sdk.client.fetch).mockRejectedValue(failure(404))
    expect(await getOrSetCart("us")).toMatchObject({ id: "cart_new" })
    expect(setCartId).toHaveBeenCalledWith("cart_new")
  })

  it("a cart that is an order already is replaced too: when the answer to that order got lost, its cookie is still here", async () => {
    jest.mocked(sdk.client.fetch).mockResolvedValue({ cart: { id: "cart_existing", region_id: "reg_us", completed_at: "2026-12-26T01:00:00.000Z" } })
    expect(await getOrSetCart("us")).toMatchObject({ id: "cart_new" })
    expect(setCartId).toHaveBeenCalledWith("cart_new")
  })

  it("reuses the existing cart when the read works", async () => {
    jest.mocked(sdk.client.fetch).mockResolvedValue({ cart: { id: "cart_existing", region_id: "reg_us" } })
    expect(await getOrSetCart("us")).toMatchObject({ id: "cart_existing" })
    expect(sdk.store.cart.create).not.toHaveBeenCalled()
  })
})

describe("readCartOrMissing (cart page)", () => {
  it("returns null with no cart cookie or a missing cart, and throws when the read fails", async () => {
    jest.mocked(getCartId).mockResolvedValueOnce(undefined as never)
    expect(await readCartOrMissing()).toBeNull()
    jest.mocked(sdk.client.fetch).mockRejectedValueOnce(failure(404))
    expect(await readCartOrMissing()).toBeNull()
    jest.mocked(sdk.client.fetch).mockRejectedValueOnce(failure())
    await expect(readCartOrMissing()).rejects.toThrow()
    jest.mocked(sdk.client.fetch).mockResolvedValueOnce({ cart: { id: "cart_existing" } })
    expect(await readCartOrMissing()).toMatchObject({ id: "cart_existing" })
  })
})

describe("placing an order on a cart the backend no longer has (404)", () => {
  it("is refused, never read as a placed order and never redirected to a confirmation", async () => {
    jest.mocked(syncCartReferral).mockResolvedValue(undefined as never)
    jest.mocked(sdk.store.cart.complete).mockRejectedValue(failure(404))
    const result = await placeOrder("cart_gone")
    expect(result).toMatchObject({ ok: false, outcome: "refused" })
    expect(redirect).not.toHaveBeenCalled()
  })
})
