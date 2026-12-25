import { sdk } from "@lib/config"
import OrderConfirmedPage from "../page"

jest.mock("next/navigation", () => ({ notFound: () => { throw new Error("Page not found") } }))
jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() } } }))
jest.mock("@lib/data/cookies", () => ({ getAuthHeaders: async () => ({}), getCacheOptions: async () => ({}) }))
jest.mock("@modules/order/templates/order-completed-template", () => () => null)
jest.mock("@modules/tracking/clarity-mask", () => () => null)

const open = (failure: Error) => {
  jest.mocked(sdk.client.fetch).mockRejectedValue(failure)
  return OrderConfirmedPage({ params: Promise.resolve({ id: "order_1" }) })
}

it("says that there is no such order only when there is none", async () => {
  await expect(open(Object.assign(new Error("Order id not found: order_1"), { status: 404 }))).rejects.toThrow("Page not found")
})

// The customer has just ordered: the error page says that the order is placed and offers to try again.
it.each([
  ["breaks", Object.assign(new Error("An unknown error occurred."), { status: 500 })],
  ["is busy", Object.assign(new Error("Too many requests"), { status: 429 })],
  ["does not answer", new TypeError("fetch failed")],
])("never says so when the backend %s", async (_, failure) => {
  await expect(open(failure)).rejects.toThrow(failure.message)
})
