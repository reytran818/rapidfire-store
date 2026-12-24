import { addCustomerAddress, login, updateCustomerAddress } from "../customer"

const fetchError = (status: number, message: string) => Object.assign(new Error(message), { status, name: "FetchError" })

const sdk = {
  auth: { login: jest.fn(), logout: jest.fn() },
  store: {
    customer: { retrieve: jest.fn().mockResolvedValue({}), createAddress: jest.fn(), updateAddress: jest.fn() },
    cart: { transferCart: jest.fn() },
  },
}
jest.mock("@lib/config", () => ({ sdk: {
  get auth() { return sdk.auth },
  get store() { return sdk.store },
} }))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("next/navigation", () => ({ redirect: jest.fn(), unstable_rethrow: () => undefined }))
jest.mock("../cookies", () => ({
  getAuthHeaders: async () => ({}),
  getCacheTag: async () => "t",
  getCartId: jest.fn(async () => "cart_1"),
  setAuthToken: jest.fn(),
  removeAuthToken: jest.fn(),
  removeCartId: jest.fn(),
  getPendingCustomer: jest.fn(async () => null),
  removePendingCustomer: jest.fn(),
  getCacheOptions: async () => ({}),
}))
jest.mock("@lib/util/shopper-ip", () => ({ withShopperIp: (f: () => Promise<unknown>) => f() }))
jest.mock("@lib/social/server", () => ({ finishPendingSocialLink: jest.fn() }))
jest.mock("../affiliate", () => ({ syncCartReferral: jest.fn() }))

const form = (entries: Record<string, string> = {}) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(entries)) f.set(k, v)
  return f
}

beforeEach(() => {
  // The jest config may reset mock implementations between tests: set what each test needs here.
  jest.requireMock("../cookies").getCartId.mockResolvedValue("cart_1")
  jest.requireMock("../cookies").getPendingCustomer.mockResolvedValue(null)
  sdk.store.customer.retrieve.mockResolvedValue({})
})

it("login still succeeds when the bag could not be moved to the account", async () => {
  sdk.auth.login.mockResolvedValue("token")
  sdk.store.cart.transferCart.mockRejectedValue(fetchError(500, "boom internals"))
  const result = await login(null, form({ email: "a@example.com", password: "pw" }))
  expect(result).toEqual({ state: "success" })
})

it("login succeeds when the transfer works", async () => {
  sdk.auth.login.mockResolvedValue("token")
  sdk.store.cart.transferCart.mockResolvedValue({})
  await expect(login(null, form({ email: "a@example.com", password: "pw" }))).resolves.toEqual({ state: "success" })
})

it("address create and update show the server's message, never an error dump", async () => {
  sdk.store.customer.createAddress.mockRejectedValue(fetchError(400, "Postal code is invalid"))
  await expect(addCustomerAddress({}, form())).resolves.toEqual({ success: false, error: "Postal code is invalid" })
  sdk.store.customer.updateAddress.mockRejectedValue(new TypeError("fetch failed"))
  const r = await updateCustomerAddress({ addressId: "a1" }, form())
  expect(r.error).toBe("We could not save that address. Please try again.")
  expect(r.error).not.toMatch(/Error:/)
})
