import { POST as retryFromEmailLog } from "../../../api/admin/email/log/[id]/retry/route"
import { retryPlan, toLogRow } from "../log"
import { handleShipmentCreated } from "../order-emails"
import { retryNotification } from "../retry"
import { digest } from "../send"
import { config, fakeContainer, fakeNotificationModule, rawOrder } from "./fakes"

jest.mock("../config", () => ({
  ...jest.requireActual("../config"),
  loadEmailRuntimeConfig: () => config(),
}))

const fulfillmentId = "ful_retry"
const key = `order-shipped:${fulfillmentId}:tracking:${digest("NEW456", 10)}`

function setup() {
  const notifications = fakeNotificationModule()
  const originalList = notifications.module.listNotifications
  const module = {
    ...notifications.module,
    retrieveNotification: jest.fn(async (id: string) => {
      const row = notifications.rows.get(id)
      if (!row) throw new Error("not found")
      return { ...row, trigger_type: "shipment.created" }
    }),
    listNotifications: jest.fn(async (filters: Record<string, any>, options?: Record<string, any>) => {
      const rows = await originalList(filters, options)
      return rows.map((row) => ({ ...row, status: notifications.rows.get(row.id)?.status }))
    }),
  }
  const order = rawOrder({ email: "buyer@example.com", customer: null, shipping_address: null,
    items: [{ id: "item_kit", product_title: "Example product", quantity: 2, detail: { quantity: 2 },
      variant: { inventory_items: [{ inventory: { id: "inv_pool" }, required_quantity: 7 }] } }],
  })
  const otherOrder = rawOrder({ id: "order_other", email: "other@example.com", customer: null, shipping_address: null })
  const fulfillments = [
    { id: "ful_other", items: [{ line_item_id: "item_kit", inventory_item_id: "inv_pool", quantity: 7 }], order: { id: order.id }, labels: [{ tracking_number: "OTHER789" }] },
    { id: fulfillmentId, items: [{ line_item_id: "item_kit", inventory_item_id: "inv_pool", quantity: 14 }], order: { id: order.id }, labels: [
      { tracking_number: "OLD123", tracking_url: "https://carrier.example.com/OLD123" },
      { tracking_number: "NEW456", tracking_url: "https://carrier.example.com/NEW456" },
    ] },
  ]
  Object.assign(order, { fulfillments })
  const orderChangeActions = [
    { order_id: order.id, action: "FULFILL_ITEM", reference: "fulfillment", reference_id: fulfillmentId,
      applied: true, details: { reference_id: "item_kit", quantity: 2 } },
    { order_id: order.id, action: "FULFILL_ITEM", reference: "fulfillment", reference_id: "ful_other",
      applied: true, details: { reference_id: "item_kit", quantity: 1 } },
    { order_id: order.id, action: "SHIP_ITEM", reference: "fulfillment", reference_id: fulfillmentId,
      applied: true, details: { reference_id: "item_kit", quantity: 2 } },
    { order_id: order.id, action: "FULFILL_ITEM", reference: "fulfillment", reference_id: fulfillmentId,
      applied: false, details: { reference_id: "item_kit", quantity: 1 } },
    { order_id: otherOrder.id, action: "FULFILL_ITEM", reference: "fulfillment", reference_id: fulfillmentId,
      applied: true, details: { reference_id: "item_kit", quantity: 1 } },
  ]
  const world = fakeContainer({ orders: [order, otherOrder], fulfillments, orderChangeActions }, notifications, { notification: module })
  return { ...world, order, fulfillments }
}

describe("Email log tracking resend retry", () => {
  it.each([false, true])("keeps purchased quantities after a catalog factor change before email replay, explicit resend: %s", async (resend) => {
    const world = setup()
    const options = resend ? { idempotencySuffix: "NEW456" } : {}
    const failedKey = resend ? key : `order-shipped:${fulfillmentId}`
    world.setFailure("provider unavailable")
    expect(await handleShipmentCreated(world.container, { id: fulfillmentId }, config(), options)).toBe("failed")
    expect(world.rows.get(failedKey)?.content.text).toContain("2 x Example product")
    world.order.items![0]!.variant!.inventory_items![0]!.required_quantity = 14
    world.setFailure()

    const res = { json: jest.fn() }
    await retryFromEmailLog({ scope: world.container, params: { id: failedKey } } as never, res as never)
    expect(res.json).toHaveBeenCalledWith({ ok: true, status: "sent" })
    const replay = world.rows.get(failedKey)!.content
    expect(replay.subject).toBe("Order #1042 has shipped")
    for (const body of [replay.html, replay.text]) {
      expect(body).toContain("2 x Example product")
      expect(body).not.toContain("1 x Example product")
      expect(body).not.toContain("Part of your order")
    }
  })

  it("uses recorded quantities when a queued subscriber runs after a catalog factor change", async () => {
    const world = setup()
    world.order.items![0]!.variant!.inventory_items![0]!.required_quantity = 14
    expect(await handleShipmentCreated(world.container, { id: fulfillmentId }, config())).toBe("sent")
    expect(world.delivered[0].content.subject).toBe("Order #1042 has shipped")
    expect(world.delivered[0].content.text).toContain("2 x Example product")
  })

  it.each([true, false])("retries the same resend when the original shipment succeeded: %s", async (originalSucceeded) => {
    const world = setup()
    if (!originalSucceeded) world.setFailure("provider unavailable")
    await handleShipmentCreated(world.container, { id: fulfillmentId }, config())
    const originalKey = `order-shipped:${fulfillmentId}`
    const originalRow = world.rows.get(originalKey)
    world.setFailure("provider unavailable")
    expect(await handleShipmentCreated(world.container, { id: fulfillmentId }, config(), { idempotencySuffix: "NEW456" })).toBe("failed")
    const failedRow = world.rows.get(key)!
    expect(failedRow.status).toBe("failure")
    world.setFailure()
    world.module.createNotifications.mockClear()

    const res = { json: jest.fn() }
    await retryFromEmailLog({ scope: world.container, params: { id: key } } as never, res as never)
    expect(res.json).toHaveBeenCalledWith({ ok: true, status: "sent" })
    expect(world.module.createNotifications).toHaveBeenCalledTimes(1)
    expect(world.rows.get(originalKey)).toBe(originalRow)
    expect(originalRow?.status).toBe(originalSucceeded ? "success" : "failure")
    const resent = world.rows.get(key)!
    expect(resent.status).toBe("success")
    expect(resent.content.text).toContain("NEW456")
    expect(resent.content.text).toContain("https://carrier.example.com/NEW456")
    expect(resent.content.text).not.toContain("OLD123")
    expect(resent.content.text).not.toContain("OTHER789")
    expect(failedRow.idempotency_key).toContain(":superseded:")
    expect(resent.data.tracking_resend).toEqual({ fulfillmentId, trackingNumber: "NEW456" })
    expect(JSON.stringify(world.order.metadata)).not.toContain("NEW456")
    expect(toLogRow({ ...resent, id: "n_retry", trigger_type: "shipment.created" })).not.toHaveProperty("data")
  })

  it.each(["missing label", "different order"])("never substitutes another label or order after %s", async (change) => {
    const world = setup()
    world.setFailure("provider unavailable")
    await handleShipmentCreated(world.container, { id: fulfillmentId }, config(), { idempotencySuffix: "NEW456" })
    if (change === "missing label") world.fulfillments[1].labels.splice(1)
    else world.fulfillments[1].order.id = "order_other"
    world.setFailure()
    world.module.createNotifications.mockClear()
    expect(await retryNotification(world.container, key, config())).toEqual({ ok: true, status: "failed" })
    expect(world.module.createNotifications).not.toHaveBeenCalled()
    expect(world.rows.get(key)?.status).toBe("failure")
  })

  it("refuses context that does not match the failed key", () => {
    expect(retryPlan({ status: "failure", trigger_type: "shipment.created", resource_id: "order_01TEST",
      idempotency_key: key, data: { tracking_resend: { fulfillmentId, trackingNumber: "OTHER789" } },
    }).retryable).toBe(false)
  })

  it("directs old tracking rows without replay context to Tracking instead of replaying the original", async () => {
    const world = setup()
    world.setFailure("provider unavailable")
    await handleShipmentCreated(world.container, { id: fulfillmentId }, config(), { idempotencySuffix: "NEW456" })
    const row = world.rows.get(key)!
    row.data = { subject: row.data.subject }
    const plan = retryPlan({ ...row, trigger_type: "shipment.created" })
    expect(plan).toEqual({ retryable: false, note: "Use the order's Tracking action to resend this tracking email" })
    world.module.createNotifications.mockClear()
    expect(await retryNotification(world.container, key, config())).toMatchObject({ ok: false, reason: "not_retryable" })
    expect(world.module.createNotifications).not.toHaveBeenCalled()
  })
})
