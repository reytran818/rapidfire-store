import { orderDeskSignals, orderPaymentSignals } from "../order-desk"
import { decide } from "./role-matrix"

const now = new Date("2026-01-01T12:00:00Z")
const order = { status: "pending", fulfillment_status: "shipped" }
it("keeps unknown, not late, late and finished states distinct at the window boundary", () => {
  expect(orderDeskSignals(order, null, now).overdue).toBeNull()
  expect(orderDeskSignals(order, { end: "invalid" }, now).overdue).toBeNull()
  expect(orderDeskSignals(order, { end: now.toISOString() }, now).overdue).toBe(false)
  expect(orderDeskSignals(order, { end: "2026-01-01T11:59:59Z" }, now).overdue).toBe(true)
  expect(orderDeskSignals({ ...order, status: "canceled" }, { end: "2026-01-01" }, now).overdue).toBe(false)
  expect(orderDeskSignals({ ...order, fulfillment_status: "delivered" }, { end: "2026-01-01" }, now).overdue).toBe(false)
  expect(orderDeskSignals({ ...order, fulfillment_status: "partially_delivered" }, { end: "2026-01-01" }, now).overdue).toBe(true)
})
it("ignores canceled shipments and never echoes arbitrary legacy metadata", () => {
  expect(orderDeskSignals({ ...order, fulfillments: [{ shipped_at: "2026-01-01T11:00:00Z", canceled_at: "2026-01-01" }, { shipped_at: "invalid" }] }, null, now).shipped_at).toBeNull()
  expect(orderDeskSignals({ ...order, custom_display_id: "42", metadata: { legacy_order_id: "legacy_test", legacy_order_number: "42", legacy_status: "arbitrary metadata" } }, null, now)).toMatchObject({ is_imported: true, legacy_status: null, overdue: null })
})
it("keeps existing delivery reads least privilege and refuses writes for the desk", () => {
  const actor = { name: "desk", role: "desk", unassigned: "read_only" as const }
  for (const path of ["/admin/deliveries", "/admin/deliveries/orders/order_example"]) {
    for (const method of ["GET", "HEAD"]) expect(decide(actor, method, path, {})).toBe(true)
    for (const method of ["POST", "PATCH", "DELETE"]) expect(decide(actor, method, path, {})).toBe(false)
  }
  expect(decide(actor, "GET", "/admin/staff/customers/lookup", {})).toBe(true)
  expect(decide({ ...actor, role: "catalog" }, "GET", "/admin/staff/customers/lookup", {})).toBe(false)
  expect(decide({ ...actor, role: "marketing" }, "GET", "/admin/staff/customers/lookup", {})).toBe(false)
})

it.each(["pp_cashapp_default", "pp_crypto_default"])("does not report paid when a live %s payment remains uncaptured", provider_id => {
  const result = orderPaymentSignals({ payment_status: "captured", total: 42, payment_collections: [
    { payments: [{ provider_id, amount: 21, captured_at: null }] },
    { payments: [{ provider_id: "pp_cashapp_default", amount: 21, captured_at: "2026-01-01" }] },
  ] })
  expect(result).toMatchObject({ payment_status: "not_paid", core_payment_status: "captured", cashapp_status: "awaiting_payment" })
})

it.each([
  { total: 0, payment_collections: [], paid: true },
  { total: null, payment_collections: [], paid: false },
  { total: 42, payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 42, raw_amount: { value: "0" }, captured_at: "2026-01-01" }] }], paid: false },
  { total: 42, payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 42, captured_at: "2026-01-01" }, { provider_id: "pp_cashapp_default", amount: 42, canceled_at: "2026-01-01" }] }], paid: true },
])("uses shared payment facts for %#", ({ paid, ...facts }) => {
  expect(orderPaymentSignals({ payment_status: "captured", ...facts }).payment_status).toBe(paid ? "captured" : "not_paid")
})

it.each([null, "2026-01-01"])("keeps canceled Cash App detail separate from another provider capture %s", captured_at => {
  expect(orderPaymentSignals({ payment_status: "captured", total: 42, payment_collections: [{ payments: [
    { provider_id: "pp_cashapp_default", amount: 42, canceled_at: "2026-01-01" },
    { provider_id: "pp_crypto_default", amount: 42, captured_at },
  ] }] })).toMatchObject({ payment_status: captured_at ? "captured" : "not_paid", cashapp_status: "canceled" })
})

it.each(["not_paid", "authorized", "partially_captured"])("uses the free-order paid rule even when core status is %s", payment_status => {
  expect(orderPaymentSignals({ payment_status, total: 0, payment_collections: [] })).toMatchObject({
    payment_status: "paid", core_payment_status: payment_status, cashapp_status: null,
  })
})
