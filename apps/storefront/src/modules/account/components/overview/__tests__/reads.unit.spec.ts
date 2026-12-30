import { sdk } from "@lib/config"
import { listOrdersPage, retrieveOrderTracking } from "@lib/data/orders"

jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() } } }))
jest.mock("@lib/data/cookies", () => ({
  getAuthHeaders: async () => ({ authorization: "fixture" }),
  getCacheOptions: async () => ({}),
}))

it("requests recorded order states without sharing order lists or tracking", async () => {
  jest.mocked(sdk.client.fetch).mockResolvedValueOnce({ orders: [], count: 0 }).mockResolvedValueOnce({ tracking: [] })
  await listOrdersPage(1)
  await retrieveOrderTracking("order_fixture")
  expect(sdk.client.fetch).toHaveBeenCalledWith("/store/orders", expect.objectContaining({
    headers: { authorization: "fixture" },
    cache: "no-store",
    query: expect.objectContaining({
      fields: expect.stringContaining("+payment_status,+fulfillment_status"),
      order: "-created_at",
    }),
  }))
  expect(sdk.client.fetch).toHaveBeenCalledWith("/store/orders/order_fixture/tracking", expect.objectContaining({ cache: "no-store" }))
})
