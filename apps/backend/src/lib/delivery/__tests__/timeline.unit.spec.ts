import { deliveryTimeline } from "../timeline"

describe("delivery status timeline", () => {
  it("does not show authorized Cash App as paid", () => {
    expect(
      deliveryTimeline({
        created_at: "2030-01-01",
                fulfillments: [],
      }, false).paid,
    ).toBe(false)
  })
  it("does not call a partially delivered order delivered", () => {
    const timeline = deliveryTimeline({
      created_at: "2030-01-01",
      items: [{ detail: { quantity: 2, delivered_quantity: 1 } }],
      fulfillments: [{ shipped_at: "2030-01-02", delivered_at: "2030-01-02" }],
    }, true)
    expect(timeline.paid).toBe(true)
    expect(timeline.out).toBe(true)
    expect(timeline.delivered).toBe(false)
  })
  it("uses Medusa's delivered quantities and ignores canceled fulfillments", () => {
    const order = {
      created_at: "2030-01-01",
      items: [{ detail: { quantity: 2, delivered_quantity: 2 } }],
      fulfillments: [
        { shipped_at: "2030-01-02", delivered_at: "2030-01-02" },
        { canceled_at: "2030-01-01" },
      ],
    }
    expect(deliveryTimeline(order, true).delivered).toBe(true)
    expect(deliveryTimeline({ ...order, status: "canceled" }, true).delivered).toBe(
      false,
    )
  })
})

describe("delivery timeline paid argument", () => {
  it("reports exactly the paid answer it is given, never the collection status", () => {
    const order = { created_at: "2030-01-01", fulfillments: [] }
    expect(deliveryTimeline(order, false).paid).toBe(false)
    expect(deliveryTimeline(order, true).paid).toBe(true)
    // @ts-expect-error paid is required: there is no default definition
    deliveryTimeline(order)
  })
})
