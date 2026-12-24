import { basisCents, commissionCents, isFullyCaptured, maskOrderNumber, reconcile, type ReconcileInput } from "../lib/commission"
import { fromCents, toCents } from "../lib/money"

describe("commission basis and maths", () => {
  it("is the item subtotal after discounts", () => {
    expect(basisCents(10000, 2500)).toBe(7500)
    expect(basisCents(10000, 0)).toBe(10000)
  })
  it("never goes below zero", () => {
    expect(basisCents(1000, 5000)).toBe(0)
  })
  it("takes the rate from the basis only (shipping and tax are not inputs)", () => {
    expect(commissionCents(basisCents(10000, 2000), 10)).toBe(800)
  })
  it("rounds to the cent, half up", () => {
    expect(commissionCents(12345, 10)).toBe(1235) // 12.345 -> 12.35
    expect(commissionCents(12344, 10)).toBe(1234)
    expect(commissionCents(999, 7.5)).toBe(75) // 0.74925 -> 0.75
    expect(commissionCents(1, 10)).toBe(0)
    expect(commissionCents(5, 10)).toBe(1) // 0.5 cent rounds up
  })
  it("handles fractional rates exactly", () => {
    expect(commissionCents(10000, 12.5)).toBe(1250)
    expect(commissionCents(3333, 12.5)).toBe(417) // 416.625
  })
  it("a zero or negative rate or basis earns nothing", () => {
    expect(commissionCents(10000, 0)).toBe(0)
    expect(commissionCents(0, 10)).toBe(0)
    expect(commissionCents(10000, -5)).toBe(0)
  })
})

describe("money conversion", () => {
  it("converts decimal major units to cents without float noise", () => {
    expect(toCents(1.005)).toBe(101)
    expect(toCents(82.99)).toBe(8299)
    expect(toCents("12.30")).toBe(1230)
    expect(toCents({ value: "7.10" })).toBe(710)
    expect(toCents(null)).toBe(0)
    expect(fromCents(8299)).toBe(82.99)
  })
})

const base: ReconcileInput = {
  accruedCents: 1000,
  canceled: false,
  orderTotalCents: 11299,
  capturedCents: 0,
  refunds: [],
  returns: [],
  basisCents: 10000, // item subtotal after discounts: $100
  shippingCents: 1299,
  taxCents: 0,
  lastCapturedAt: null,
  holdDays: 30,
  now: new Date("2026-10-11T12:00:00Z"),
  currentStatus: "pending",
}
const itemRefund = (cents: number) => ({ id: "refund_fixture", amountCents: cents,
  allocation: { items_cents: cents, shipping_cents: 0, tax_cents: 0, return_links: [] } })
const shippingRefund = (cents: number) => ({ id: "refund_fixture", amountCents: cents,
  allocation: { items_cents: 0, shipping_cents: cents, tax_cents: 0, return_links: [] } })
const captured = (over: Partial<ReconcileInput> = {}): ReconcileInput => ({
  ...base,
  capturedCents: 11299,
  lastCapturedAt: new Date("2026-09-01T00:00:00Z"),
  ...over,
})

describe("commission lifecycle", () => {
  it("stays pending while the order is unpaid (Cash App before Mark paid)", () => {
    expect(reconcile(base)).toMatchObject({ status: "pending", commissionCents: 1000, paid: false })
  })
  it("stays pending when only part of the order was captured", () => {
    expect(reconcile(captured({ capturedCents: 5000 })).status).toBe("pending")
  })
  it("stays pending inside the hold period", () => {
    const r = reconcile(captured({ lastCapturedAt: new Date("2026-10-01T00:00:00Z") }))
    expect(r.status).toBe("pending")
    expect(r.eligibleAt?.toISOString()).toBe("2026-10-31T00:00:00.000Z")
  })
  it("becomes approved once paid and past the hold", () => {
    expect(reconcile(captured())).toMatchObject({ status: "approved", commissionCents: 1000 })
  })
  it("a hold of 0 days approves at capture", () => {
    const at = new Date("2026-10-11T12:00:00Z")
    expect(reconcile(captured({ holdDays: 0, lastCapturedAt: at })).status).toBe("approved")
  })
  it("cancellation reverses it, before or after approval", () => {
    expect(reconcile(base).commissionCents).toBe(1000)
    expect(reconcile({ ...base, canceled: true })).toMatchObject({ status: "reversed", commissionCents: 0 })
    expect(reconcile(captured({ canceled: true, currentStatus: "approved" }))).toMatchObject({ status: "reversed", commissionCents: 0 })
  })
  it("a partial refund of item money reduces the commission in proportion and keeps it approved", () => {
    const r = reconcile(captured({ refunds: [itemRefund(5000)], currentStatus: "approved" }))
    expect(r.status).toBe("approved")
    expect(r.commissionCents).toBe(500) // half of the $100 items refunded
  })
  it("rounds a refunded commission to the cent", () => {
    expect(reconcile(captured({ accruedCents: 701, refunds: [itemRefund(3333)] })).commissionCents).toBe(467) // 701 * (1 - 0.3333)
  })
  it("a full ITEM refund without shipping reverses the commission", () => {
    expect(reconcile(captured({ refunds: [itemRefund(10000)] }))).toMatchObject({ status: "reversed", commissionCents: 0 })
  })
  it("a refund of the whole order total (items and shipping) reverses it", () => {
    expect(reconcile(captured({ refunds: [{ id: "full_refund", amountCents: 11299 }] }))).toMatchObject({ status: "reversed", commissionCents: 0 })
  })
  it("a shipping-only (or tax-only) refund does not cut the commission", () => {
    expect(reconcile(captured({ refunds: [shippingRefund(1299)] })).commissionCents).toBe(1000)
    expect(reconcile(captured({ refunds: [shippingRefund(500)] })).commissionCents).toBe(1000)
  })
  it("items recorded as returned count even when the refund is small", () => {
    expect(reconcile(captured({ refunds: [shippingRefund(800)], returns: [{ id: "return_line", valueCents: 2500, receivedCents: 2500 }] })).commissionCents).toBe(750)
  })
  it("a refund can never exceed what was captured", () => {
    expect(reconcile(captured({ refunds: [{ id: "full_refund", amountCents: 99999 }] })).commissionCents).toBe(0)
  })
  it("refuses ambiguous partial refunds instead of assigning them to shipping", () => {
    expect(() => reconcile(captured({ refunds: [{ id: "refund_fixture", amountCents: 500 }] }))).toThrow(/allocation/i)
  })
  it("a referral already paid out stays paid; a later refund only reduces what is owed (clawback)", () => {
    const r = reconcile(captured({ currentStatus: "paid", refunds: [itemRefund(5000)] }))
    expect(r).toMatchObject({ status: "paid", commissionCents: 500 })
    expect(reconcile(captured({ currentStatus: "paid", canceled: true }))).toMatchObject({ status: "paid", commissionCents: 0 })
  })
  it("a rejected referral never earns", () => {
    expect(reconcile(captured({ currentStatus: "rejected" }))).toMatchObject({ status: "rejected", commissionCents: 0 })
  })
  it("running it again with the same facts gives the same answer", () => {
    const input = captured({ refunds: [itemRefund(2000)] })
    expect(reconcile(input)).toEqual(reconcile(input))
  })
  it("isFullyCaptured needs the whole total", () => {
    expect(isFullyCaptured(10000, 10000)).toBe(true)
    expect(isFullyCaptured(10000, 9999)).toBe(false)
    expect(isFullyCaptured(0, 0)).toBe(false)
  })
})

describe("maskOrderNumber", () => {
  it("shows only the last 3 characters", () => {
    expect(maskOrderNumber(1042)).toBe("#•••042")
    expect(maskOrderNumber("RF-1234567")).toBe("#•••567")
    expect(maskOrderNumber(null)).toBe("#•••")
  })
})

it.each(["approved", "paid"] as const)("fully received quantities reverse a %s commission even when stored basis exceeds observed return cents", (currentStatus) => {
  expect(reconcile(captured({
    accruedCents: 1971, basisCents: 19709, currentStatus, allItemsReturned: true,
    returns: [{ id: "rounded_returns", valueCents: 19700, receivedCents: 19700 }],
  }))).toMatchObject({ commissionCents: 0, refundedRatio: 1, status: currentStatus === "paid" ? "paid" : "reversed" })
})
