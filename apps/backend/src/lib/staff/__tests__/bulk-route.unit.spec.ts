import { POST } from "../../../api/admin/staff/orders/bulk/route"

jest.mock("../order-actions", () => ({
  fulfilOrder: async (_scope: unknown, id: string) => ({ order_id: id, status: "done", message: "Fulfilled" }),
  shipOrder: async (_scope: unknown, id: string) => ({ order_id: id, status: "done", message: "Shipped" }),
}))
jest.mock("../role-lookup", () => ({ roleOf: async () => "support" }))

it.each(["fulfil", "ship"])("allows API-key bulk %s just as the gate does", async (action) => {
  let payload: unknown
  await POST({
    auth_context: { actor_id: "apk_test", actor_type: "api-key" },
    body: { action, orders: [{ order_id: "order_test" }] },
    scope: {},
  } as never, { locals: {}, json: (body: unknown) => { payload = body } } as never)
  expect(payload).toMatchObject({ done: 1, failed: 0 })
})

it.each(["fulfil", "ship"])("still refuses a support user's bulk %s", async (action) => {
  await expect(POST({
    auth_context: { actor_id: "user_support", actor_type: "user" },
    body: { action, orders: [{ order_id: "order_test" }] },
    scope: {},
  } as never, { locals: {}, json: () => undefined } as never)).rejects.toMatchObject({ type: "forbidden" })
})
