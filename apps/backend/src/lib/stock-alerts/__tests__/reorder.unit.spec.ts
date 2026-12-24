import { DAY_MS } from "../rules"
import { pickReorderCandidate, type OrderFact } from "../reorder"

const NOW = Date.UTC(2026, 9, 17, 12, 0, 0)
const daysAgo = (n: number) => NOW - n * DAY_MS
const published = () => true

const order = (placedAtMs: number, lines: Array<[string, string | null]>, extra: Partial<OrderFact> = {}): OrderFact => ({
  status: "completed",
  paid: true,
  placedAtMs,
  lines: lines.map(([productId, variantId]) => ({ productId, variantId })),
  ...extra,
})

describe("pickReorderCandidate", () => {
  it("picks a product bought on a steady rhythm when its due date is a few days away", () => {
    // bought every 30 days: last on 27 days ago, so due in 3 days
    const orders = [order(daysAgo(57), [["prod_a", "var_a_eighth"]]), order(daysAgo(27), [["prod_a", "var_a_eighth"]])]
    const out = pickReorderCandidate(orders, NOW, published)
    expect(out).toMatchObject({ productId: "prod_a", variantId: "var_a_eighth", intervalDays: 30 })
  })

  it("stays quiet before the reminder window and after the due date has passed", () => {
    const early = [order(daysAgo(40), [["prod_a", "v"]]), order(daysAgo(10), [["prod_a", "v"]])]
    expect(pickReorderCandidate(early, NOW, published)).toBeNull()
    const late = [order(daysAgo(70), [["prod_a", "v"]]), order(daysAgo(40), [["prod_a", "v"]])]
    expect(pickReorderCandidate(late, NOW, published)).toBeNull()
  })

  it("never counts cancelled, unpaid or draft orders", () => {
    const orders = [
      order(daysAgo(57), [["prod_a", "v"]]),
      order(daysAgo(27), [["prod_a", "v"]], { status: "canceled" }),
      order(daysAgo(20), [["prod_a", "v"]], { paid: false }),
      order(daysAgo(19), [["prod_a", "v"]], { status: "draft" }),
    ]
    expect(pickReorderCandidate(orders, NOW, published)).toBeNull()
  })

  it("never reminds about a product that is no longer published", () => {
    const orders = [order(daysAgo(57), [["prod_a", "v"]]), order(daysAgo(27), [["prod_a", "v"]])]
    expect(pickReorderCandidate(orders, NOW, () => false)).toBeNull()
  })

  it("prefers the most overdue product when several are due", () => {
    const orders = [
      order(daysAgo(57), [["prod_a", "v"]]), // every 30 days, due in about 2 days
      order(daysAgo(27), [["prod_a", "v"]]),
      order(daysAgo(59), [["prod_b", "v"]]), // every 30 days, due in about 1 day: the more overdue one
      order(daysAgo(29), [["prod_b", "v"]]),
      order(daysAgo(40), [["prod_c", "v"]]), // not due yet
      order(daysAgo(10), [["prod_c", "v"]]),
    ]
    const out = pickReorderCandidate(orders, NOW, published)
    expect(out?.productId).toBe("prod_b")
  })

  it("needs two purchases of the product before it estimates anything", () => {
    expect(pickReorderCandidate([order(daysAgo(30), [["prod_a", "v"]])], NOW, published)).toBeNull()
  })
})
