import { ORDER_FRESH_MS, orderVerifier } from "../service-access"

const NOW = new Date("2026-10-11T20:00:00Z")

function containerWith(order: Record<string, unknown> | undefined) {
  return {
    resolve: () => ({ graph: async () => ({ data: order ? [order] : [] }) }),
  } as never
}

describe("visitor tracking: purchase claims are checked against the order", () => {
  const fresh = new Date(NOW.getTime() - 60_000)

  it("accepts a recent order and returns its own total and currency", async () => {
    const verify = orderVerifier(containerWith({ id: "o1", total: 61.499, currency_code: "usd", created_at: fresh, status: "pending" }), () => NOW)
    expect(await verify("o1")).toEqual({ value: 61.5, currency_code: "USD" })
  })

  it("refuses an unknown order, a canceled order and an old order", async () => {
    expect(await orderVerifier(containerWith(undefined), () => NOW)("nope")).toBeNull()
    expect(await orderVerifier(containerWith({ id: "o", total: 5, currency_code: "usd", created_at: fresh, status: "canceled" }), () => NOW)("o")).toBeNull()
    const old = new Date(NOW.getTime() - ORDER_FRESH_MS - 1000)
    expect(await orderVerifier(containerWith({ id: "o", total: 5, currency_code: "usd", created_at: old, status: "completed" }), () => NOW)("o")).toBeNull()
  })

  it("an order with no creation time is not trusted", async () => {
    expect(await orderVerifier(containerWith({ id: "o", total: 5, currency_code: "usd" }), () => NOW)("o")).toBeNull()
  })
})
