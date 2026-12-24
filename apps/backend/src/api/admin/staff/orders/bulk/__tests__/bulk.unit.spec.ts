import { POST } from "../route"
import { fulfilOrder, shipOrder } from "../../../../../../lib/staff/order-actions"

jest.mock("../../../../../../lib/staff/order-actions", () => ({ fulfilOrder: jest.fn(), shipOrder: jest.fn() }))

it.each(["fulfil", "ship"])("permits an authenticated API key to bulk %s", async (action) => {
  const result = { order_id: "order_test", status: "done" }
  ;(fulfilOrder as jest.Mock).mockResolvedValue(result)
  ;(shipOrder as jest.Mock).mockResolvedValue(result)
  const json = jest.fn()
  await POST({ auth_context: { actor_id: "apk_test", actor_type: "api-key" }, body: { action, orders: [{ order_id: "order_test" }] }, scope: { resolve: () => { throw new Error("Unexpected user lookup") } } } as never, { json, locals: {} } as never)
  expect(json).toHaveBeenCalledWith(expect.objectContaining({ done: 1 }))
})

describe("notify_customer means the same for fulfil and ship", () => {
  const call = async (action: string, notify?: boolean) => {
    ;(fulfilOrder as jest.Mock).mockClear()
    ;(shipOrder as jest.Mock).mockClear()
    ;(fulfilOrder as jest.Mock).mockResolvedValue({ order_id: "o", status: "done" })
    ;(shipOrder as jest.Mock).mockResolvedValue({ order_id: "o", status: "done" })
    await POST({ auth_context: { actor_id: "apk_test", actor_type: "api-key" }, body: { action, orders: [{ order_id: "order_test" }], ...(notify === undefined ? {} : { notify_customer: notify }) }, scope: {} } as never, { json: jest.fn(), locals: {} } as never)
    return ((action === "fulfil" ? fulfilOrder : shipOrder) as jest.Mock).mock.calls[0][3].noNotification
  }
  it.each(["fulfil", "ship"])("%s emails unless told not to", async (action) => {
    expect(await call(action)).toBe(false)
    expect(await call(action, true)).toBe(false)
    expect(await call(action, false)).toBe(true)
  })
})
