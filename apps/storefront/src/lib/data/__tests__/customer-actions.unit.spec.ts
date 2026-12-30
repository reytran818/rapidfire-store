import { ShopperMessage } from "@lib/util/action-result"
import { signup, addCustomerAddress, login, signInAgain, updateCustomerAddress } from "../customer"

const fetchError = (status: number, message: string) => Object.assign(new Error(message), { status, name: "FetchError" })

const sdk = {
  auth: { register: jest.fn(), login: jest.fn(), logout: jest.fn() },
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
  setPendingCustomer: jest.fn(),
  removeAuthToken: jest.fn(),
  removeCartId: jest.fn(),
  getPendingCustomer: jest.fn(async () => null),
  removePendingCustomer: jest.fn(),
  getCacheOptions: async () => ({}),
}))
jest.mock("@lib/util/shopper-ip", () => ({ withShopperIp: (f: () => Promise<unknown>) => f() }))
jest.mock("@lib/social/server", () => ({ finishPendingSocialLink: jest.fn() }))
jest.mock("../affiliate", () => ({ syncCartReferral: jest.fn() }))
jest.mock("../friends", () => ({ bindFriend: jest.fn(async () => true), visitFriend: jest.fn(async () => null) }))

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

it("login binds a pending invitation and still succeeds when binding fails", async () => {
  const { bindFriend } = jest.requireMock("../friends") as { bindFriend: jest.Mock }
  sdk.auth.login.mockResolvedValue("token")
  sdk.store.cart.transferCart.mockResolvedValue({})
  bindFriend.mockClear().mockRejectedValueOnce(new Error("temporary"))
  const result = await login(null, form({ email: "a@example.com", password: "pw" })).catch(() => "threw")
  expect(bindFriend).toHaveBeenCalled()
  expect(result).toEqual({ state: "success" })
})

describe("the cart that is in the browser at a sign-in", () => {
  const { removeCartId } = jest.requireMock("../cookies") as { removeCartId: jest.Mock }
  const signIn = () => login(null, form({ email: "a@example.com", password: "pw" }))
  beforeEach(() => {
    removeCartId.mockClear()
    sdk.auth.login.mockResolvedValue("token")
  })

  it("leaves the browser when it belongs to another account", async () => {
    sdk.store.cart.transferCart.mockRejectedValue(fetchError(404, "Cart not found"))
    await expect(signIn()).resolves.toEqual({ state: "success" })
    expect(removeCartId).toHaveBeenCalledTimes(1)
  })

  it("stays when it was moved, and when it only could not be moved right now", async () => {
    sdk.store.cart.transferCart.mockResolvedValue({})
    await signIn()
    for (const status of [409, 500]) {
      sdk.store.cart.transferCart.mockRejectedValue(fetchError(status, "not now"))
      await signIn()
    }
    expect(removeCartId).not.toHaveBeenCalled()
  })
})

it("login succeeds when the transfer works", async () => {
  sdk.auth.login.mockResolvedValue("token")
  sdk.store.cart.transferCart.mockResolvedValue({})
  await expect(login(null, form({ email: "a@example.com", password: "pw" }))).resolves.toEqual({ state: "success" })
})

describe("a sign-in that another page asked for", () => {
  const { redirect } = jest.requireMock("next/navigation") as { redirect: jest.Mock }
  const signIn = (return_to?: string) => {
    const data = form({ email: "a@example.com", password: "pw" })
    if (return_to !== undefined) data.set("return_to", return_to)
    return login(null, data)
  }

  beforeEach(() => {
    redirect.mockClear()
    sdk.auth.login.mockResolvedValue("token")
    sdk.store.cart.transferCart.mockResolvedValue({})
  })

  it("goes back there once it worked", async () => {
    await signIn("/us/checkout")
    expect(redirect).toHaveBeenCalledWith("/us/checkout")
  })

  it("goes nowhere when the password was wrong", async () => {
    sdk.auth.login.mockRejectedValue(fetchError(401, "Invalid email or password"))
    await expect(signIn("/us/checkout")).resolves.toMatchObject({ state: "error" })
    expect(redirect).not.toHaveBeenCalled()
  })

  it.each([undefined, "", "/checkout", "//evil.example/us/", "https://evil.example/us/", "/\\evil.example/us/"])("stays on the account page for %p", async (return_to) => {
    await expect(signIn(return_to)).resolves.toEqual({ state: "success" })
    expect(redirect).not.toHaveBeenCalled()
  })

  // The browser drops the "..", and Next would open what is left, "//evil.example/", as another site.
  it.each(["/us/..//evil.example/", "/us/%2e%2e%2f%2fevil.example/", "/us/https://evil.example"])("never leads to another site: %s", async (return_to) => {
    await signIn(return_to)
    expect(redirect).toHaveBeenCalledWith("/us/account")
  })

  it("is asked for again when it ran out at checkout, and the cart stays in this browser", async () => {
    const cookies = jest.requireMock("../cookies") as Record<string, jest.Mock>
    cookies.removeCartId.mockClear()
    await signInAgain("/us/checkout")
    expect(cookies.removeAuthToken).toHaveBeenCalled()
    expect(cookies.removeCartId).not.toHaveBeenCalled()
    expect(redirect).toHaveBeenCalledWith("/us/account?returnTo=%2Fus%2Fcheckout")
  })

  // The page asks for it by its own address, and anybody can send this action something else.
  it.each([
    ["/us/checkout/return", "/us/account?returnTo=%2Fus%2Fcheckout%2Freturn"],
    ["//evil.example/us/", "/us/account?returnTo=%2F%2Fevil.example%2Fus%2F"],
    ["/../evil/", "/us/account?returnTo=%2F..%2Fevil%2F"],
  ])("leads from %s to the sign-in of this shop, and back after its own check", async (page, address) => {
    await signInAgain(page)
    expect(redirect).toHaveBeenCalledWith(address)
  })
})

it("address create and update show the server's message, never an error dump", async () => {
  sdk.store.customer.createAddress.mockRejectedValue(new ShopperMessage("Postal code is invalid"))
  await expect(addCustomerAddress({}, form())).resolves.toEqual({ success: false, error: "Postal code is invalid" })
  sdk.store.customer.updateAddress.mockRejectedValue(new TypeError("fetch failed"))
  const r = await updateCustomerAddress({ addressId: "a1" }, form())
  expect(r.error).toBe("We could not save that address. Please try again.")
  expect(r.error).not.toMatch(/Error:/)
})

it.each([400, 401, 422, 500])("registration keeps an unreviewed %i private", async (status) => {
  sdk.auth.register.mockRejectedValueOnce(fetchError(status, "private database statement"))
  await expect(signup(null, form())).resolves.toEqual({ state: "error", error: "Something went wrong. Please try again." })
})

it.each([true, false])("continues through login on registration, existing identity %s", async (existing) => {
  if (existing) sdk.auth.register.mockRejectedValueOnce(Object.assign(fetchError(401, "Identity with email already exists"), { statusText: "Unauthorized" }))
  else sdk.auth.register.mockResolvedValueOnce("token")
  sdk.auth.login.mockResolvedValue("token")
  await expect(signup(null, form({ email: "shop@example.com" }))).resolves.toEqual({ state: "success" })
})
