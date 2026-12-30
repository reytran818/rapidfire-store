// The overview page reaches the cart queue (rec-rail -> bag-context -> data/cart -> config -> server-only). Without this
// stand-in the real package throws on load, and in a one-process run that failed load also broke the next file that
// mocks it (rail-budget: the resolver keeps the id it worked out for the real module).
jest.mock("server-only", () => ({}), { virtual: true })
import Orders from "../@dashboard/orders/page"
import Profile from "../@dashboard/profile/page"
import Addresses from "../@dashboard/addresses/page"
import EmailPreferences from "../@dashboard/email-preferences/page"
import Affiliate from "../@dashboard/affiliate/page"
import Overview from "../@dashboard/page"
import OrderDetail, { generateMetadata } from "../@dashboard/orders/details/[id]/page"
import { retrieveCustomer } from "@lib/data/customer"
import { retrieveOrder } from "@lib/data/orders"

jest.mock("next/navigation", () => ({ notFound: () => { throw new Error("404") } }))
jest.mock("@lib/data/customer", () => ({ retrieveCustomer: jest.fn(async () => null) }))
jest.mock("@lib/data/orders", () => ({ listOrdersPage: jest.fn(async () => ({ kind: "signed-out" })), listOrders: jest.fn(async () => null), retrieveOrder: jest.fn(async () => null) }))
jest.mock("@lib/util/order-paging", () => ({ parseOrdersPage: () => 1, loadOrdersView: jest.fn(async () => ({ kind: "signed-out" })) }))
jest.mock("@lib/data/personalization-server", () => ({ buyAgainForRequest: jest.fn(), forYouForRequest: jest.fn() }))
jest.mock("@lib/data/loyalty", () => ({ retrieveLoyalty: jest.fn(async () => null) }))
jest.mock("@lib/data/regions", () => ({ listRegions: jest.fn(async () => []), getRegion: jest.fn(async () => ({})) }))
jest.mock("@lib/data/social-auth", () => ({ getSignInMethods: jest.fn(async () => null), getEnabledSocialProviders: jest.fn(async () => ({ google: false, apple: false })) }))
jest.mock("@lib/data/affiliate", () => ({ retrieveAffiliate: jest.fn(async () => null) }))
jest.mock("@lib/data/email-preferences", () => ({ retrieveEmailPreferences: jest.fn(async () => null) }))
jest.mock("@lib/data/delivery", () => ({ getOrderDelivery: jest.fn() }))
jest.mock("@modules/account/templates/account-layout", () => ({ getAccountAffiliate: jest.fn(async () => false) }))
jest.mock("@modules/account/components/order-overview", () => () => null)
jest.mock("@modules/account/components/orders-pagination", () => () => null)
jest.mock("@modules/account/components/transfer-request-form", () => () => null)
jest.mock("@modules/account/components/account-nav", () => () => null)
jest.mock("@modules/personal/buy-again-section", () => () => null)
jest.mock("@modules/account/components/overview", () => () => null)
jest.mock("@modules/account/components/refer-card", () => () => null)
jest.mock("@modules/account/components/profile-phone", () => () => null)
jest.mock("@modules/account/components/profile-billing-address", () => () => null)
jest.mock("@modules/account/components/profile-email", () => () => null)
jest.mock("@modules/account/components/profile-name", () => () => null)
jest.mock("@modules/account/components/address-book", () => () => null)
jest.mock("@modules/account/components/email-preferences", () => () => null)
jest.mock("@modules/account/components/sign-in-methods", () => () => null)
jest.mock("@modules/affiliate/dashboard", () => () => null)
jest.mock("@modules/order/templates/order-details-template", () => () => null)

const props = { params: Promise.resolve({ countryCode: "us", id: "unavailable" }), searchParams: Promise.resolve({}) }
it.each([
  ["orders", Orders], ["profile", Profile], ["addresses", Addresses],
  ["email preferences", EmailPreferences], ["affiliate", Affiliate], ["overview", Overview], ["order detail", OrderDetail],
] as const)("leaves signed-out %s to the sign-in slot without exposing private content or throwing 404", async (_, Page) => {
  expect(await Page(props)).toBeNull()
})
it("keeps signed-out order metadata generic and never reads the order", async () => {
  const meta = await generateMetadata(props)
  expect(meta.title).toBe("Sign in")
  expect(meta.robots).toEqual({ index: false, follow: false })
  expect(retrieveOrder).not.toHaveBeenCalled()
})
it("still rejects an unavailable order for an authenticated shopper", async () => {
  jest.mocked(retrieveCustomer).mockResolvedValueOnce({ id: "customer_test" } as NonNullable<Awaited<ReturnType<typeof retrieveCustomer>>>)
  await expect(OrderDetail(props)).rejects.toThrow("404")
})
