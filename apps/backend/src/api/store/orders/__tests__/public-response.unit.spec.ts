import { dirname, join } from "node:path"
import { ContainerRegistrationKeys, createMedusaContainer, Modules } from "@medusajs/framework/utils"
import middlewares from "../../../middlewares"

jest.mock("@medusajs/core-flows", () => {
  const actual = jest.requireActual("@medusajs/core-flows")
  const transfer = () => ({ run: async () => ({}) })
  return { ...actual, acceptOrderTransferWorkflow: transfer, declineOrderTransferRequestWorkflow: transfer,
    cancelOrderTransferRequestWorkflow: transfer, requestOrderTransferWorkflow: transfer }
})

const api = join(dirname(require.resolve("@medusajs/medusa/package.json")), "dist/api/store")
const fulfillment = {
  id: "ful_test", packed_at: "2026-01-01", shipped_at: "2026-01-02", delivered_at: null, canceled_at: null,
  created_by: "staff_private", marked_shipped_by: "staff_private", provider_id: "private_provider",
  data: { private: "provider_private" }, metadata: { note: "private_note" },
  delivery_address: { metadata: { private: true } },
  items: [{ id: "fi_test", line_item_id: "line_test", quantity: 2, metadata: { private: true } }],
}

it.each([
  ["orders/[id]/route.js", "GET", "/store/orders/order_test"],
  ["orders/route.js", "GET", "/store/orders"],
  ...["accept", "decline", "cancel", "request"].map((action) => [
    `orders/[id]/transfer/${action}/route.js`, "POST", `/store/orders/order_test/transfer/${action}`,
  ]),
  ["carts/[id]/complete/route.js", "POST", "/store/carts/cart_test/complete"],
])("projects fulfillment data after the native %s %s entrypoint", async (file, method, url) => {
  const order = { id: "order_test", status: "pending", version: 1, fulfillments: [fulfillment], payment_collections: [] }
  const graph = jest.fn(async (_args: any) => ({ data: [structuredClone(order)], metadata: { count: 1, skip: 0, take: 10 } }))
  const scope = createMedusaContainer()
  scope.register(ContainerRegistrationKeys.REMOTE_QUERY, { resolve: () => async () => ({ rows: [structuredClone(order)], metadata: { count: 1, skip: 0, take: 10 } }) })
  scope.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph }) })
  scope.register(Modules.WORKFLOW_ENGINE, { resolve: () => ({ run: async () => ({ result: { id: order.id }, transaction: { hasFinished: () => true } }) }) })
  const req: any = { scope, method, originalUrl: `${url}?fields=id`, params: { id: "order_test" },
    query: { fields: "id" }, queryConfig: { fields: file === "orders/route.js" ? ["id", "*fulfillments"] : ["id"], pagination: {} }, validatedBody: { token: "test" },
    auth_context: file === "orders/[id]/route.js" || file === "carts/[id]/complete/route.js"
      ? undefined : { actor_id: "cus_test", actor_type: "customer" }, filterableFields: {} }
  const sent = jest.fn()
  const res: any = { status: jest.fn(), json: sent }
  res.status.mockReturnValue(res)
  // Execute the registered response boundary, followed by the installed route and real order read workflow.
  for (const route of middlewares.routes ?? []) {
    const pattern = route.matcher
    if (typeof pattern === "string" && pattern === "/store/orders*" && url.startsWith("/store/orders") ||
        typeof pattern === "string" && pattern === "/store/carts*" && url.startsWith("/store/carts")) {
      for (const middleware of route.middlewares ?? []) {
        if (middleware.name === "publicOrderResponse") middleware(req, res, () => {})
      }
    }
  }
  await require(join(api, file))[method](req, res)
  const body = sent.mock.calls[0][0]
  const returned = body.order ?? body.orders[0]
  expect(returned.fulfillments).toEqual([{
    id: "ful_test", packed_at: "2026-01-01", shipped_at: "2026-01-02", delivered_at: null, canceled_at: null,
    items: [{ id: "fi_test", line_item_id: "line_test", quantity: 2 }],
  }])
  expect(JSON.stringify(body)).not.toContain("private")
  if (file === "orders/[id]/route.js") expect(graph.mock.calls[0][0]).toMatchObject({ fields: expect.arrayContaining(["fulfillments.*"]) })
})

it("keeps BigNumber-shaped fulfillment item quantities as plain numbers", () => {
  const { publicOrderResponse } = require("../public-response")
  const sent = jest.fn()
  const res: any = { json: sent }
  publicOrderResponse({} as never, res, () => {})
  const quantity = { value: "2", numeric: 2, toJSON() { return 2 }, valueOf() { return 2 } }
  res.json({ order: { fulfillments: [{ id: "ful_1", metadata: { private: true }, items: [{ id: "fi_1", quantity, metadata: { private: true } }] }] } })
  const item = sent.mock.calls[0][0].order.fulfillments[0].items[0]
  expect(item).toEqual({ id: "fi_1", quantity: 2 })
})
