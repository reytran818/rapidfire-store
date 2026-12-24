import { deliveryOrderPaid } from "../paid"

const pay = (extra: Record<string, unknown> = {}) => ({
  provider_id: "pp_crypto_default",
  amount: 50,
  captured_at: null,
  canceled_at: null,
  ...extra,
})

describe("deliveryOrderPaid (same rule as the fulfillment guard)", () => {
  it("is paid for a free order with nothing captured", () => {
    expect(deliveryOrderPaid({ payment_collections: [] }, 0)).toBe(true)
    expect(
      deliveryOrderPaid({ payment_collections: [{ status: "not_paid", payments: [] }] }, "0")
    ).toBe(true)
  })

  it("is not paid when a completed collection only holds a canceled payment", () => {
    const order = {
      payment_collections: [
        { status: "completed", payments: [pay({ captured_at: "2026-01-01", canceled_at: "2026-01-02" })] },
      ],
    }
    expect(deliveryOrderPaid(order, 50)).toBe(false)
  })

  it("is not paid when the total is unknown and nothing is captured", () => {
    expect(deliveryOrderPaid({ payment_collections: [] }, null)).toBe(false)
  })

  it("is paid with a live captured payment even if the collection status is not completed", () => {
    const order = {
      payment_collections: [{ status: "authorized", payments: [pay({ captured_at: "2026-01-01" })] }],
    }
    expect(deliveryOrderPaid(order, 50)).toBe(true)
  })

  it("is not paid while another live payment awaits capture", () => {
    const order = {
      payment_collections: [
        { status: "completed", payments: [pay({ captured_at: "2026-01-01" }), pay()] },
      ],
    }
    expect(deliveryOrderPaid(order, 50)).toBe(false)
  })
})
