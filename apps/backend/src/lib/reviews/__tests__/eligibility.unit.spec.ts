import { evaluateEligibility, isPaidOrder, orderHasProduct, type EligibilityOrder } from "../eligibility"
import { reviewerDisplayName } from "../display-name"
import { summariseRatings } from "../aggregate"

const paid = (id: string, productIds: string[], extra: Partial<EligibilityOrder> = {}): EligibilityOrder => ({
  id,
  status: "pending",
  created_at: "2026-10-01T00:00:00Z",
  items: productIds.map((product_id) => ({ product_id })),
  payment_collections: [{ status: "completed", captured_amount: 42, refunded_amount: 0 }],
  ...extra,
})

describe("isPaidOrder", () => {
  it("needs money captured and not fully refunded", () => {
    expect(isPaidOrder(paid("o1", ["p1"]))).toBe(true)
    expect(isPaidOrder(paid("o1", ["p1"], { payment_collections: [{ status: "awaiting", captured_amount: 0, refunded_amount: 0 }] }))).toBe(false)
    expect(isPaidOrder(paid("o1", ["p1"], { payment_collections: [{ captured_amount: 42, refunded_amount: 42 }] }))).toBe(false)
    expect(isPaidOrder(paid("o1", ["p1"], { payment_collections: [{ captured_amount: 42, refunded_amount: 10 }] }))).toBe(true)
    expect(isPaidOrder(paid("o1", ["p1"], { payment_collections: [] }))).toBe(false)
    expect(isPaidOrder(paid("o1", ["p1"], { payment_collections: null }))).toBe(false)
  })

  it("reads amounts that arrive as strings or BigNumber-like objects", () => {
    expect(isPaidOrder(paid("o1", ["p1"], { payment_collections: [{ captured_amount: "42.50", refunded_amount: "0" }] }))).toBe(true)
    expect(isPaidOrder(paid("o1", ["p1"], { payment_collections: [{ captured_amount: { value: "42" }, refunded_amount: { value: "0" } }] }))).toBe(true)
  })

  it("never counts a canceled order, even when money was captured", () => {
    expect(isPaidOrder(paid("o1", ["p1"], { status: "canceled" }))).toBe(false)
  })
})

describe("evaluateEligibility", () => {
  it("is eligible with a paid order containing the product, and names that order", () => {
    const r = evaluateEligibility({ productId: "p1", orders: [paid("o1", ["p1", "p2"])], alreadyReviewed: false })
    expect(r).toEqual({ eligible: true, reason: "ok", order_id: "o1" })
  })

  it("uses the newest qualifying order", () => {
    const r = evaluateEligibility({
      productId: "p1",
      orders: [paid("old", ["p1"], { created_at: "2026-01-01T00:00:00Z" }), paid("new", ["p1"], { created_at: "2026-09-01T00:00:00Z" })],
      alreadyReviewed: false,
    })
    expect(r.order_id).toBe("new")
  })

  it("is not eligible for a product that is only in an unpaid, canceled or other order", () => {
    const unpaid = paid("o1", ["p1"], { payment_collections: [{ captured_amount: 0, refunded_amount: 0 }] })
    const canceled = paid("o2", ["p1"], { status: "canceled" })
    const other = paid("o3", ["p9"])
    for (const orders of [[], [unpaid], [canceled], [other], [unpaid, canceled, other]]) {
      expect(evaluateEligibility({ productId: "p1", orders, alreadyReviewed: false })).toEqual({
        eligible: false,
        reason: "no_paid_order",
        order_id: null,
      })
    }
  })

  it("one review per product per customer, whatever its status", () => {
    expect(evaluateEligibility({ productId: "p1", orders: [paid("o1", ["p1"])], alreadyReviewed: true })).toEqual({
      eligible: false,
      reason: "already_reviewed",
      order_id: null,
    })
  })

  it("orderHasProduct ignores null items", () => {
    expect(orderHasProduct({ id: "o", items: [null, { product_id: null }, { product_id: "p1" }] }, "p1")).toBe(true)
    expect(orderHasProduct({ id: "o", items: null }, "p1")).toBe(false)
  })
})

describe("reviewerDisplayName", () => {
  it("is first name and last initial only", () => {
    expect(reviewerDisplayName("alex", "Rivera")).toBe("Alex R.")
    expect(reviewerDisplayName("  Mary Ann ", "o'Neil")).toBe("Mary O.")
    expect(reviewerDisplayName("José", "Álvarez")).toBe("José Á.")
  })
  it("never leaks an email or digits, and falls back when there is no name", () => {
    expect(reviewerDisplayName("a@b.com", "x")).toBe("Verified customer")
    expect(reviewerDisplayName("", "")).toBe("Verified customer")
    expect(reviewerDisplayName(null, "Smith")).toBe("Verified customer")
    expect(reviewerDisplayName("1234", "")).toBe("Verified customer")
    expect(reviewerDisplayName("Sam", null)).toBe("Sam")
  })
})

describe("summariseRatings", () => {
  it("averages to one decimal and counts a histogram", () => {
    const s = summariseRatings([5, 4, 4, 5, 3])
    expect(s).toEqual({ count: 5, average: 4.2, histogram: [0, 0, 1, 2, 2] })
  })
  it("ignores invalid values and is null with none", () => {
    expect(summariseRatings([])).toEqual({ count: 0, average: null, histogram: [0, 0, 0, 0, 0] })
    expect(summariseRatings([0, 6, 2.5, null, undefined, 5]).count).toBe(1)
  })
})
