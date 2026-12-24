import { signup, signout, requestAccountClaim, resetCustomerPassword } from "../customer"
import { sdk } from "@lib/config"
import { redirect } from "next/navigation"
import { removeAuthToken, removeCartId } from "../cookies"

jest.mock("@lib/config", () => ({ sdk: {
  auth: { register: jest.fn(), login: jest.fn(async () => "customer-token"), logout: jest.fn(async () => undefined), resetPassword: jest.fn(), updateProvider: jest.fn() },
  store: { customer: { retrieve: jest.fn(async () => ({ customer: { id: "cus_test" } })) } },
} }))
jest.mock("@lib/util/shopper-ip", () => ({ withShopperIp: (job: () => unknown) => job() }))
jest.mock("@lib/social/server", () => ({ finishPendingSocialLink: jest.fn() }))
jest.mock("../email-preferences", () => ({ requestMarketingOptIn: jest.fn() }))
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }))
jest.mock("next/navigation", () => ({ redirect: jest.fn() }))
jest.mock("../cookies", () => ({
  getAuthHeaders: jest.fn(), getCacheOptions: jest.fn(), getCacheTag: async (tag: string) => tag,
  getCartId: async () => undefined, getPendingCustomer: jest.fn(), removeAuthToken: jest.fn(), removeCartId: jest.fn(),
  removePendingCustomer: jest.fn(), setAuthToken: jest.fn(), setPendingCustomer: jest.fn(),
}))
const form = (values: Record<string, string>) => {
  const data = new FormData()
  for (const [key, value] of Object.entries(values)) data.set(key, value)
  return data
}

it("preserves the registered identifier from signup through recovery, reset and automatic sign-in", async () => {
  const email = "SHOPPER@example.com"
  await signup(null, form({ email, password: "temporary-password" }))
  expect(sdk.auth.register).toHaveBeenCalledWith("customer", "emailpass", expect.objectContaining({ email }))
  await signout("us")
  jest.mocked(sdk.auth.login).mockClear()
  expect(await requestAccountClaim(null, form({ email: ` ${email} ` }))).toEqual({ state: "sent", email })
  expect(sdk.auth.resetPassword).toHaveBeenCalledWith("customer", "emailpass", { identifier: email })
  await resetCustomerPassword(null, form({ email, token: "reset-token", password: "replacement-password", password_confirmation: "replacement-password" }))
  expect(sdk.auth.updateProvider).toHaveBeenCalledWith("customer", "emailpass", { email, password: "replacement-password" }, "reset-token")
  expect(sdk.auth.login).toHaveBeenCalledWith("customer", "emailpass", { email, password: "replacement-password" })
  expect(redirect).toHaveBeenCalledWith("/us/account")
})

it("never substitutes a case-colliding identifier", async () => {
  await requestAccountClaim(null, form({ email: "shopper@example.com" }))
  expect(sdk.auth.resetPassword).toHaveBeenLastCalledWith("customer", "emailpass", { identifier: "shopper@example.com" })
})

it("removes the local token and bag even when remote logout rejects", async () => {
  jest.mocked(removeAuthToken).mockClear()
  jest.mocked(removeCartId).mockClear()
  jest.mocked(redirect).mockClear()
  jest.mocked(sdk.auth.logout).mockRejectedValueOnce(new Error("logout unavailable"))

  await expect(signout("us")).resolves.toBeUndefined()

  expect(removeAuthToken).toHaveBeenCalledTimes(1)
  expect(removeCartId).toHaveBeenCalledTimes(1)
  expect(redirect).toHaveBeenCalledWith("/us/account")
})

it("uses the link's exact identifier for the reset and subsequent password sign-in", async () => {
  jest.mocked(sdk.auth.login).mockClear()
  await resetCustomerPassword(null, form({
    email: "SHOPPER@example.com", token: "reset-token", password: "replacement-password",
    password_confirmation: "replacement-password",
  }))
  expect(sdk.auth.updateProvider).toHaveBeenLastCalledWith("customer", "emailpass", {
    email: "SHOPPER@example.com", password: "replacement-password",
  }, "reset-token")
  expect(sdk.auth.login).toHaveBeenCalledWith("customer", "emailpass", {
    email: "SHOPPER@example.com", password: "replacement-password",
  })
})
