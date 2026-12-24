import { inView } from "../order-views"

const packed = { shipped_at: null, canceled_at: null }
const shipped = { shipped_at: "2026-01-01T00:00:00Z", canceled_at: null }
const delivered = { ...shipped, delivered_at: "2026-01-02T00:00:00Z" }
const remaining = { quantity: null, detail: { quantity: "3", fulfilled_quantity: "1" } }
const complete = { quantity: null, detail: { quantity: "3", fulfilled_quantity: "3" } }

describe("Order tools queues with split fulfillments", () => {
  it.each(["partially_shipped", "partially_delivered"])("keeps %s orders with unpacked items in fulfil", (fulfillment_status) => {
    const order = { status: "pending", fulfillment_status, items: [complete, remaining], fulfillments: [delivered] }
    expect(inView("fulfil", order)).toBe(true)
    expect(inView("ship", order)).toBe(false)
  })

  it.each(["partially_shipped", "partially_delivered"])("keeps %s orders with an active unshipped fulfillment in ship", (fulfillment_status) => {
    const order = { status: "pending", fulfillment_status, items: [complete], fulfillments: [delivered, packed] }
    expect(inView("ship", order)).toBe(true)
    expect(inView("fulfil", order)).toBe(false)
  })

  it("keeps a split order in both queues when packing and shipping remain", () => {
    const order = { status: "pending", fulfillment_status: "partially_delivered", items: [remaining], fulfillments: [delivered, packed] }
    expect(inView("fulfil", order)).toBe(true)
    expect(inView("ship", order)).toBe(true)
  })

  it("ignores canceled fulfillments and removes orders when all work is done", () => {
    const order = { status: "pending", fulfillment_status: "partially_fulfilled", items: [complete], fulfillments: [shipped, { ...packed, canceled_at: "2026-01-01" }] }
    expect(inView("fulfil", order)).toBe(false)
    expect(inView("ship", order)).toBe(false)
    expect(inView("open", order)).toBe(true)
  })

  it("uses each line's remaining quantity and prefers the order detail quantity", () => {
    const order = { status: "pending", fulfillment_status: "not_fulfilled", items: [{ quantity: 99, detail: { quantity: 1, fulfilled_quantity: 1 } }] }
    expect(inView("fulfil", order)).toBe(false)
    expect(inView("fulfil", { ...order, items: [complete, remaining] })).toBe(true)
    expect(inView("fulfil", { ...order, items: [{ quantity: 2, detail: { fulfilled_quantity: 1 } }] })).toBe(true)
    expect(inView("fulfil", { ...order, items: [] })).toBe(false)
  })

  it.each(["canceled", "archived", "completed"])("excludes %s orders even with work remaining", (status) => {
    const order = { status, items: [remaining], fulfillments: [packed] }
    for (const view of ["fulfil", "ship", "open"] as const) {
      expect(inView(view, order)).toBe(false)
    }
  })

  it("excludes imported history even with work remaining", () => {
    const order = { status: "pending", custom_display_id: "42", metadata: { legacy_order_id: "legacy_test", legacy_order_number: "42" }, items: [remaining], fulfillments: [packed] }
    for (const view of ["fulfil", "ship", "open"] as const) {
      expect(inView(view, order)).toBe(false)
    }
  })
})
