import { loadPaidCheckTotal } from "../../../../../modules/cashapp-payment/lib/fulfillment-guard"
import { GET } from "../route"
import { getOrdersListWorkflow } from "@medusajs/core-flows"
import { orderDeliveryView } from "../../../../../lib/delivery/orders"
import { findOrderIdsByNumber } from "../../../../../lib/staff/order-number"

jest.mock("../../../../../modules/cashapp-payment/lib/fulfillment-guard", () => ({ ...jest.requireActual("../../../../../modules/cashapp-payment/lib/fulfillment-guard"), loadPaidCheckTotal: jest.fn(async () => 42) }))
jest.mock("@medusajs/core-flows", () => ({ getOrdersListWorkflow: jest.fn() }))
jest.mock("../../../../../lib/delivery/orders", () => ({ orderDeliveryView: jest.fn() }))
jest.mock("../../../../../lib/inventory/settle", () => ({ dbOf: jest.fn() }))
jest.mock("../../../../../lib/staff/order-number", () => ({ findOrderIdsByNumber: jest.fn(async () => ["order_test"]) }))

const row = (extra = {}) => ({ id: "order_test", display_id: 1, status: "pending", fulfillment_status: "shipped", payment_status: "captured", created_at: "2026-01-01", ...extra })
const run = jest.fn()
async function call(order: unknown, query = {}) {
  run.mockResolvedValue({ result: { rows: [order] } })
  const json = jest.fn()
  await GET({ query, scope: {} } as never, { json } as never)
  return json.mock.calls[0][0].orders[0]
}
beforeEach(() => {
  jest.clearAllMocks()
  ;(getOrdersListWorkflow as unknown as jest.Mock).mockReturnValue({ run })
  ;(orderDeliveryView as jest.Mock).mockResolvedValue(null)
})

it("returns shipment, ETA, booked window end and an overdue signal", async () => {
  ;(orderDeliveryView as jest.Mock).mockResolvedValue({ label: "Booked window", end: "2020-01-01T12:00:00Z", eta: "Call for ETA" })
  const result = await call(row({ fulfillments: [{ shipped_at: "2020-01-01T10:00:00Z" }, { shipped_at: "2019-01-01", canceled_at: "2019-01-02" }] }), { view: "open" })
  expect(result).toMatchObject({ shipped_at: "2020-01-01T10:00:00.000Z", window_end: "2020-01-01T12:00:00.000Z", eta: "Call for ETA", overdue: true, expected_delivery_source: "booked_window" })
  expect(run.mock.calls[0][0].input.fields).toEqual(expect.arrayContaining(["fulfillments.shipped_at", "fulfillments.canceled_at"]))
})

it("does not turn missing promises or imported history into late orders", async () => {
  expect(await call(row(), { view: "open" })).toMatchObject({ shipped_at: null, window_end: null, overdue: null, expected_delivery_source: "unknown" })
  expect(await call(row({ fulfillment_status: "delivered" }), { view: "open" })).toMatchObject({ overdue: false })
  ;(orderDeliveryView as jest.Mock).mockResolvedValue({ end: "2020-01-01", label: "Old" })
  const imported = await call(row({ custom_display_id: "42", metadata: { legacy_order_id: "legacy_test", legacy_order_number: "42", legacy_status: "awaiting_courier_pickup", private_value: "excluded" } }), { number: "42" })
  expect(findOrderIdsByNumber).toHaveBeenCalled()
  expect(imported).toMatchObject({ imported: true, is_imported: true, legacy_status: "awaiting_courier_pickup", overdue: null })
  expect(imported).not.toHaveProperty("metadata")
})

it("does not trust legacy_status on a native order", async () => {
  expect(await call(row({ metadata: { legacy_status: "resend" } }), { view: "open" })).toMatchObject({ is_imported: false, legacy_status: null })
})

it("shows an authorized Cash App order as not paid in the list and exact-number read", async () => {
  for (const query of [{ view: "open" }, { number: "42" }]) {
    const result = await call(row({ payment_status: "authorized", payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 42, captured_at: null, canceled_at: null }] }] }), query)
    expect(result).toMatchObject({ payment_status: "not_paid", core_payment_status: "authorized", cashapp_status: "awaiting_payment" })
    expect(run.mock.calls.at(-1)[0].input.fields).toContain("payment_collections.payments.provider_id")
  }
})
it("does not call canceled or partially captured Cash App paid and keeps refund status", async () => {
  for (const [extra, expected] of [
    [{ captured_at: null, canceled_at: "2026-01-01" }, "canceled"],
    [{ captured_at: null, captures: [{ amount: 1 }] }, "awaiting_payment"],
    [{ captured_at: "2026-01-01" }, "paid"],
  ] as const) {
    const result = await call(row({ payment_status: "partially_refunded", payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 42, ...extra }] }] }), { number: "42" })
    expect(result.cashapp_status).toBe(expected === "paid" ? "partially_refunded" : expected)
    expect(result.payment_status).toBe(expected === "paid" ? "partially_refunded" : expected === "canceled" ? "canceled" : "partially_refunded")
  }
})
it("recognizes every registered Cash App provider instance, including historical instances", async () => {
  const result = await call(row({ payment_status: "authorized", payment_collections: [{ payments: [{ provider_id: "pp_cashapp_previous", amount: 42, captured_at: null }] }] }), { number: "42" })
  expect(result).toMatchObject({ payment_status: "not_paid", cashapp_status: "awaiting_payment" })
})
it("keeps a canceled unpaid order out of awaiting-payment replies", async () => {
  const result = await call(row({ status: "canceled", payment_status: "authorized", payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 42, captured_at: null, canceled_at: null }] }] }), { number: "42" })
  expect(result).toMatchObject({ payment_status: "canceled", cashapp_status: "canceled" })
})

it("checks all payment amounts in list and lookup, using the shared original total for free orders", async () => {
  for (const query of [{ view: "open" }, { number: "42" }]) {
    expect(await call(row({ total: 0, payment_collections: [{ payments: [
      { provider_id: "pp_cashapp_default", amount: 21, captured_at: null },
      { provider_id: "pp_cashapp_default", amount: 21, captured_at: "2026-01-01" },
    ] }] }), query)).toMatchObject({ payment_status: "not_paid" })
    expect(run.mock.calls.at(-1)[0].input.fields).toEqual(expect.arrayContaining(["payment_collections.payments.amount", "payment_collections.payments.raw_amount"]))
    ;(loadPaidCheckTotal as jest.Mock).mockResolvedValueOnce(42)
    expect(await call(row({ total: 0, payment_collections: [] }), query)).toMatchObject({ payment_status: "not_paid" })
    ;(loadPaidCheckTotal as jest.Mock).mockResolvedValueOnce(0)
    expect(await call(row({ total: 42, payment_status: "captured", payment_collections: [] }), query)).toMatchObject({ payment_status: "captured" })
  }
})

it.each(["partially_shipped", "partially_delivered"])("keeps a paid %s split order in both work queues without exposing item facts", async (fulfillment_status) => {
  const order = row({
    fulfillment_status,
    items: [{ quantity: null, detail: { quantity: 3, fulfilled_quantity: 2 } }],
    fulfillments: [
      { shipped_at: "2026-01-01", delivered_at: fulfillment_status === "partially_delivered" ? "2026-01-02" : null, canceled_at: null },
      { shipped_at: null, canceled_at: null },
    ],
    payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 42, captured_at: "2026-01-01" }] }],
  })
  for (const view of ["fulfil", "ship"]) {
    const result = await call(order, { view })
    expect(result).toMatchObject({ id: "order_test", payment_status: "captured", fulfillment_status })
    expect(result).not.toHaveProperty("items")
    expect(result).not.toHaveProperty("fulfillments")
  }
})

it("requests line quantities and active shipment facts for queue selection", async () => {
  await call(row(), { view: "open" })
  expect(run.mock.calls[0][0].input.fields).toEqual(expect.arrayContaining([
    "items.detail.quantity", "items.detail.fulfilled_quantity", "fulfillments.shipped_at", "fulfillments.canceled_at",
  ]))
})

it("keeps a finished split order out of fulfil and ship", async () => {
  const order = row({
    fulfillment_status: "partially_delivered",
    items: [{ detail: { quantity: 3, fulfilled_quantity: 3 } }],
    fulfillments: [{ shipped_at: "2026-01-01", canceled_at: null }, { shipped_at: null, canceled_at: "2026-01-01" }],
  })
  expect(await call(order, { view: "fulfil" })).toBeUndefined()
  expect(await call(order, { view: "ship" })).toBeUndefined()
})
it.each(["partially_captured", "partially_refunded", "refunded"])("preserves %s payment facts independently of fulfillment eligibility", async payment_status => {
  for (const query of [{ view: "open" }, { number: "42" }]) {
    const result = await call(row({ payment_status, payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 100, captured_at: null, captures: [{ amount: 20 }] }] }] }), query)
    expect(result).toMatchObject({ payment_status, core_payment_status: payment_status, paid: false, cashapp_status: "awaiting_payment" })
  }
})
