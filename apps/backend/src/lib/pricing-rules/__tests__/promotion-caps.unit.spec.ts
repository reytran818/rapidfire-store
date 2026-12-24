import { amountToCents } from "../money"
import { overCapCodes, planPromotionCaps } from "../promotion-caps"

const adj = (id: string, code: string, amount: number, item = id) => ({ id, item_id: item, code, amount })
const caps = [{ code: "FIRE20", max_discount_cents: 10_000 }]

describe("planPromotionCaps", () => {
  it("leaves a discount at or under the cap alone", () => {
    expect(planPromotionCaps([adj("a", "FIRE20", 60), adj("b", "FIRE20", 40)], caps, amountToCents).changes).toEqual([])
  })

  it("20% of $700 = $140 is cut to the $100 cap", () => {
    const rows = [adj("a", "FIRE20", 100), adj("b", "FIRE20", 40)]
    const plan = planPromotionCaps(rows, caps, amountToCents)
    const after = rows.map((r) => plan.changes.find((c) => c.id === r.id)?.cents ?? amountToCents(r.amount))
    expect(after.reduce((a, b) => a + b, 0)).toBe(10_000)
    expect(after).toEqual([7143, 2857])
    expect(plan.summary).toEqual([{ code: "FIRE20", before_cents: 14_000, after_cents: 10_000, cap_cents: 10_000 }])
  })

  it("the parts add up to the cap exactly whatever the split", () => {
    const rows = [adj("a", "FIRE20", 33.33), adj("b", "FIRE20", 33.33), adj("c", "FIRE20", 33.34), adj("d", "FIRE20", 50)]
    const plan = planPromotionCaps(rows, [{ code: "fire20", max_discount_cents: 9999 }], amountToCents)
    const after = rows.map((r) => plan.changes.find((c) => c.id === r.id)?.cents ?? amountToCents(r.amount))
    expect(after.reduce((a, b) => a + b, 0)).toBe(9999)
  })

  it("only touches the capped code and matches the code case-insensitively", () => {
    const rows = [adj("a", "fire20", 150), adj("b", "OTHER", 500)]
    const plan = planPromotionCaps(rows, caps, amountToCents)
    expect(plan.changes.map((c) => c.id)).toEqual(["a"])
    expect(plan.changes[0].cents).toBe(10_000)
  })

  it("a $0 cap removes the discount", () => {
    const plan = planPromotionCaps([adj("a", "FIRE20", 10)], [{ code: "FIRE20", max_discount_cents: 0 }], amountToCents)
    expect(plan.changes).toEqual([{ id: "a", item_id: "a", code: "FIRE20", cents: 0 }])
  })

  it("overCapCodes reports only codes above their cap", () => {
    expect(overCapCodes([adj("a", "FIRE20", 100.01)], caps, amountToCents)).toEqual(["FIRE20"])
    expect(overCapCodes([adj("a", "FIRE20", 100)], caps, amountToCents)).toEqual([])
    expect(overCapCodes([adj("a", "X", 9999)], caps, amountToCents)).toEqual([])
  })
})
