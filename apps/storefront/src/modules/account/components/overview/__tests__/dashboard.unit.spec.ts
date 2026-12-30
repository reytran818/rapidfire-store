import type { HttpTypes } from "@medusajs/types"
import { dashboardOrders, greeting, orderState, profileStep } from "../dashboard"

function order(id: string, fulfillment = "not_fulfilled", payment = "captured", status = "pending") {
  return { id, fulfillment_status: fulfillment, payment_status: payment, status } as HttpTypes.StoreOrder
}

it.each([
  [order("waiting"), "Waiting to ship", "Paid", true],
  [order("due", "not_fulfilled", "not_paid"), "Awaiting payment", "Unpaid", true],
  [order("authorized", "not_fulfilled", "authorized"), "Awaiting payment", "Payment authorized", true],
  [order("partial", "partially_shipped"), "Partly shipped", "Paid", true],
  [order("sent", "shipped"), "Shipped", "Paid", true],
  [order("part", "partially_delivered"), "Partly delivered", "Paid", true],
  [order("done", "delivered"), "Delivered", "Paid", false],
  [order("void", "not_fulfilled", "not_paid", "canceled"), "Cancelled", "Cancelled. No payment is recorded", false],
  [order("refund", "shipped", "refunded"), "Shipped", "Refunded", false],
  [order("adjusted", "shipped", "partially_refunded"), "Shipped", "Partly refunded", true],
  [order("closed", "not_fulfilled", "captured", "completed"), "Completed", "Paid", false],
  [order("old", "not_fulfilled", "captured", "archived"), "Archived", "Paid", false],
  [order("unknown", "", ""), "Order placed", "Payment status unavailable", true],
] as const)("keeps recorded fulfillment and payment distinct for %j", (record, title, payment, active) => {
  expect(orderState(record)).toMatchObject({ title, payment, active })
})

// One table for every state the customer can meet: [fulfillment, payment, status] -> title, payment line, steps.
const D = "done", P = "partly", T = "todo"
it.each([
  ["awaiting payment", ["not_fulfilled", "awaiting", "pending"], "Awaiting payment", "Payment pending", [D, T, T, T]],
  ["paid", ["not_fulfilled", "captured", "pending"], "Waiting to ship", "Paid", [D, D, T, T]],
  ["packing", ["partially_fulfilled", "captured", "pending"], "Packing your order", "Paid", [D, D, T, T]],
  ["packed", ["fulfilled", "captured", "pending"], "Packed, ready to ship", "Paid", [D, D, T, T]],
  ["partly shipped", ["partially_shipped", "captured", "pending"], "Partly shipped", "Paid", [D, D, P, T]],
  ["shipped", ["shipped", "captured", "pending"], "Shipped", "Paid", [D, D, D, T]],
  ["partly delivered, shipping not proven", ["partially_delivered", "captured", "pending"], "Partly delivered", "Paid", [D, D, P, P]],
  ["delivered", ["delivered", "captured", "completed"], "Delivered", "Paid", [D, D, D, D]],
  ["cancelled unpaid", ["not_fulfilled", "canceled", "canceled"], "Cancelled", "Cancelled, you were not charged", [D, T, T, T]],
  ["cancelled, payment never taken", ["not_fulfilled", "awaiting", "canceled"], "Cancelled", "Cancelled, you were not charged", [D, T, T, T]],
  ["cancelled, no payment record", ["not_fulfilled", "not_paid", "canceled"], "Cancelled", "Cancelled. No payment is recorded", [D, T, T, T]],
  ["cancelled paid, refund not recorded", ["not_fulfilled", "captured", "canceled"], "Cancelled", "Payment received. No refund is recorded yet", [D, D, T, T]],
  ["cancelled, part paid", ["not_fulfilled", "partially_captured", "canceled"], "Cancelled", "Part of your payment was received. No refund is recorded yet", [D, P, T, T]],
  ["cancelled and refunded", ["not_fulfilled", "refunded", "canceled"], "Cancelled", "Refunded", [D, D, T, T]],
  ["cancelled, partly refunded", ["not_fulfilled", "partially_refunded", "canceled"], "Cancelled", "Partly refunded. The rest is not refunded yet", [D, D, T, T]],
  ["refunded", ["not_fulfilled", "refunded", "pending"], "Refunded", "Refunded", [D, D, T, T]],
  ["partly refunded", ["not_fulfilled", "partially_refunded", "pending"], "Order placed", "Partly refunded", [D, D, T, T]],
] as const)("order table: %s", (_name, [stage, pay, status], title, payment, states) => {
  expect(orderState(order("x", stage, pay, status))).toMatchObject({ title, payment, states, steps: states.map((s) => s === "done") })
})

it("never says refunded for money the payment record does not show as refunded", () => {
  for (const pay of ["captured", "partially_captured", "canceled", "not_paid", "awaiting", "authorized"]) {
    expect(orderState(order("x", "not_fulfilled", pay, "canceled")).payment).not.toMatch(/^Refunded$/)
  }
})

it("keeps placed and paid done on a partly delivered order, and shows Shipped as partly without proof", () => {
  expect(orderState(order("a", "partially_delivered", "captured")).steps).toEqual([true, true, false, false])
})

it("does not infer payment from a partial delivery", () => {
  expect(orderState(order("a", "partially_delivered", "authorized")).states).toEqual(["done", "todo", "partly", "partly"])
})

const lines = (...q: [number, number][]) => ({
  items: q.map(([quantity, shipped_quantity]) => ({ quantity, detail: { quantity, shipped_quantity } })),
}) as unknown as Partial<HttpTypes.StoreOrder>

it("never marks Shipped done on a partly delivered order unless the item quantities prove it", () => {
  const base = order("a", "partially_delivered", "captured")
  expect(orderState({ ...base, ...lines([2, 2], [1, 0]) } as HttpTypes.StoreOrder).states).toEqual([D, D, P, P])
  expect(orderState({ ...base, ...lines([2, 2], [1, 1]) } as HttpTypes.StoreOrder).states).toEqual([D, D, D, P])
  expect(orderState({ ...base, items: [] } as HttpTypes.StoreOrder).states[2]).toBe(P)
  expect(orderState({ ...base, items: [{ quantity: 1, detail: { quantity: 1 } }] } as unknown as HttpTypes.StoreOrder).states[2]).toBe(P)
  expect(orderState(order("s", "shipped")).states[2]).toBe(D)
})

it("says a cancelled order with no payment record has no recorded payment, and not charged only when the record says so", () => {
  const text = (pay: string) => orderState(order("x", "not_fulfilled", pay, "canceled")).payment
  expect(text("not_paid")).toBe("Cancelled. No payment is recorded")
  for (const pay of ["canceled", "authorized", "awaiting"]) expect(text(pay)).toBe("Cancelled, you were not charged")
})

it("looks for an open order on at most three pages and then shows recent orders with no featured one", async () => {
  const { readDashboardOrders } = await import("../dashboard")
  const delivered = Array.from({ length: 10 }, (_, i) => order(String(i), "delivered"))
  const page = jest.fn(async () => ({ ok: true as const, count: 100, orders: delivered }))
  expect(await readDashboardOrders(page)).toEqual({ hero: null, recent: delivered.slice(0, 3) })
  expect(page).toHaveBeenCalledTimes(3)
  // an open order on page 3 is still found
  const hero = order("late")
  const p3 = jest.fn().mockResolvedValueOnce({ ok: true, count: 100, orders: delivered }).mockResolvedValueOnce({ ok: true, count: 100, orders: delivered }).mockResolvedValueOnce({ ok: true, count: 100, orders: [hero] })
  expect((await readDashboardOrders(p3))?.hero).toEqual(hero)
})

it("chooses the newest open order in server order and never repeats it", () => {
  const first = order("a", "delivered")
  const hero = order("b", "partially_shipped")
  const older = order("c")
  expect(dashboardOrders([first, hero, older])).toEqual({ hero, recent: [first, older] })
  expect(dashboardOrders([first])).toEqual({ hero: null, recent: [first] })
  expect(dashboardOrders([])).toEqual({ hero: null, recent: [] })
  expect(dashboardOrders(null)).toBeNull()
})

it("greets without a missing name, preserves long names and offers just one optional step", () => {
  expect(greeting("  ")).toBe("Hello")
  expect(greeting(null)).toBe("Hello")
  const long = "A".repeat(180)
  expect(greeting(" " + long + " ")).toBe("Hello, " + long)
  expect(profileStep({} as HttpTypes.StoreCustomer)).toBe("Add your name")
  expect(profileStep({ first_name: long } as HttpTypes.StoreCustomer)).toBe("Add your last name")
  expect(profileStep({ last_name: long } as HttpTypes.StoreCustomer)).toBe("Add your first name")
})

it("finds an open order behind a page of completed orders and stops reading there", async () => {
  const { readDashboardOrders } = await import("../dashboard")
  const delivered = Array.from({ length: 10 }, (_, i) => order(String(i), "delivered"))
  const hero = order("older")
  const page = jest.fn()
    .mockResolvedValueOnce({ ok: true, count: 30, orders: delivered })
    .mockResolvedValueOnce({ ok: true, count: 30, orders: [hero] })
  expect(await readDashboardOrders(page)).toEqual({ hero, recent: delivered.slice(0, 3) })
  expect(page.mock.calls).toEqual([[1], [2]])
})

it("never treats an incomplete history as a new account", async () => {
  const { readDashboardOrders } = await import("../dashboard")
  expect(await readDashboardOrders(async () => ({ ok: false, unauthorized: false }))).toBeNull()
  expect(await readDashboardOrders(async () => ({ ok: true, count: 4, orders: [] }))).toBeNull()
})
