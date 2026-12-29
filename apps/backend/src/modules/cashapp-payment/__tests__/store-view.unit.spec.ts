import { toStoreView } from "../lib/views"

const config = { autoCancelHours: 48, reportedGraceHours: 24, cashtag: "ExampleTag" } as never
const placed = "2026-12-01T00:00:00.000Z"
const loaded = (order: object | null = {}, record: object | null = null) => ({
  payment: { id: "pay_1", amount_cents: 1000, currency_code: "usd", reference: "RF-7K2Q", captured_at: null, canceled_at: null },
  order: order && { id: "order_1", status: "pending", created_at: placed, ...order },
  record,
}) as never

it("gives the shopper the time that is left by the clock of the server", () => {
  const at = (now: string) => toStoreView(loaded(), config, new Date(now))
  expect(at("2026-12-02T00:00:00.000Z")).toMatchObject({ status: "awaiting_payment", pay_by: "2026-12-03T00:00:00.000Z", pay_in_ms: 24 * 3_600_000 })
  expect(at("2026-12-09T00:00:00.000Z").pay_in_ms).toBe(0)
  expect(toStoreView(loaded(null), config, new Date(placed))).toMatchObject({ pay_by: null, pay_in_ms: null })
})
