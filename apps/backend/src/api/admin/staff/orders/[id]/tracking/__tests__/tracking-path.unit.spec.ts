import { GET, POST } from "../route"
import { handleShipmentCreated } from "../../../../../../../lib/email/order-emails"

jest.mock("../../../../../../../lib/email/order-emails", () => ({ handleShipmentCreated: jest.fn() }))

it.each(["failed", "skipped"])("reports %s honestly and retries the same label through the widget endpoint", async (outcome) => {
  const fulfillment = { id: "ful_shipped", shipped_at: "2026-02-01", canceled_at: null, items: [], labels: [] }
  const order = { id: "order_1", display_id: 1, status: "pending", items: [], shipping_methods: [], fulfillments: [fulfillment] }
  const update = jest.fn(async (_id: string, input: Record<string, unknown>) => { Object.assign(fulfillment, input); return {} })
  const scope = { resolve: (key: string) => {
    if (key === "query") return { graph: async () => ({ data: [order] }) }
    if (key === "locking") return { execute: async (_key: string, fn: () => Promise<unknown>) => fn() }
    if (key === "fulfillment") return { updateFulfillment: update }
    return { info: jest.fn(), error: jest.fn() }
  } }
  const request = { params: { id: "order_1" }, scope, auth_context: { actor_id: "staff_1", actor_type: "user" },
    body: { fulfillment_id: "ful_shipped", carrier: "ups", tracking_number: "1Z999AA10123456784", resend_email: true } }
  const read = { json: jest.fn() }
  await GET(request as never, read as never)
  expect(read.json.mock.calls[0][0].fulfillments[0]).toMatchObject({ needs_tracking: true })
  const send = jest.mocked(handleShipmentCreated).mockReset().mockResolvedValueOnce(outcome as "failed" | "skipped").mockResolvedValueOnce("sent")
  const first = { locals: {}, json: jest.fn() }
  await POST(request as never, first as never)
  expect(first.json.mock.calls[0][0].result.message).toMatch(/No email was sent/)
  const second = { locals: {}, json: jest.fn() }
  await POST(request as never, second as never)
  expect(second.json.mock.calls[0][0].result.message).toMatch(/customer was emailed/)
  expect(update).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1][3]).toEqual({ idempotencySuffix: "1Z999AA10123456784" })
})
