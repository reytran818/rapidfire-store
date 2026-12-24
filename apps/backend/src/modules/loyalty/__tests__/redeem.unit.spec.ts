import { availableToHold, clampRedeemCents, maxRedeemCents, planRepay, planTakeBack } from "../lib/redeem"

const base = {
  availableCents: 5_000,
  clawbackCents: 0,
  itemBasisCents: 10_000,
  totalBeforeCreditCents: 11_299,
  minOrderCents: 5_000,
  maxPercent: 100,
  minCashDueCents: 100,
}

describe("maxRedeemCents", () => {
  it("is the balance when the balance is the smallest limit", () => {
    expect(maxRedeemCents(base)).toEqual({ maxCents: 5_000, reason: null })
  })
  it("never exceeds the item subtotal after discounts, so shipping is still paid", () => {
    expect(maxRedeemCents({ ...base, availableCents: 99_999 }).maxCents).toBe(10_000)
  })
  it("honours the max percent of the order", () => {
    expect(maxRedeemCents({ ...base, availableCents: 99_999, maxPercent: 50 }).maxCents).toBe(5_000)
    expect(maxRedeemCents({ ...base, availableCents: 99_999, maxPercent: 33 }).maxCents).toBe(3_300)
  })
  it("always leaves the minimum cash due, so the total never reaches zero", () => {
    // free-shipping order: total equals the items
    const cap = maxRedeemCents({ ...base, availableCents: 99_999, totalBeforeCreditCents: 15_000, itemBasisCents: 15_000 })
    expect(cap.maxCents).toBe(14_900)
  })
  it("refuses below the minimum order", () => {
    expect(maxRedeemCents({ ...base, itemBasisCents: 4_999 })).toEqual({ maxCents: 0, reason: "below_minimum" })
    expect(maxRedeemCents({ ...base, itemBasisCents: 5_000 }).maxCents).toBe(5_000)
  })
  it("refuses with a clawback outstanding, however large the balance", () => {
    expect(maxRedeemCents({ ...base, clawbackCents: 1 })).toEqual({ maxCents: 0, reason: "clawback" })
  })
  it("refuses with no balance", () => {
    expect(maxRedeemCents({ ...base, availableCents: 0 })).toEqual({ maxCents: 0, reason: "no_balance" })
  })
  it("refuses when nothing would be payable", () => {
    expect(maxRedeemCents({ ...base, totalBeforeCreditCents: 100 }).reason).toBe("nothing_payable")
  })
})

describe("clampRedeemCents", () => {
  const cap = { maxCents: 3_000, reason: null } as const
  it("null means all", () => expect(clampRedeemCents(null, cap)).toBe(3_000))
  it("never exceeds the cap or goes negative", () => {
    expect(clampRedeemCents(9_999, cap)).toBe(3_000)
    expect(clampRedeemCents(-5, cap)).toBe(0)
    expect(clampRedeemCents(1_234.9, cap)).toBe(1_234)
    expect(clampRedeemCents(Number.NaN, cap)).toBe(0)
  })
})

describe("holds and clawbacks", () => {
  it("other carts' holds reduce what a new hold may use", () => {
    expect(availableToHold(1_000, 400)).toBe(600)
    expect(availableToHold(1_000, 5_000)).toBe(0)
  })
  it("a take-back never drives the balance negative: the rest becomes a clawback", () => {
    expect(planTakeBack(1_000, 300)).toEqual({ debitCents: 300, clawbackCents: 0 })
    expect(planTakeBack(200, 300)).toEqual({ debitCents: 200, clawbackCents: 100 })
    expect(planTakeBack(0, 300)).toEqual({ debitCents: 0, clawbackCents: 300 })
  })
  it("new credit repays the clawback first", () => {
    expect(planRepay(100, 250)).toEqual({ repayCents: 100, toBalanceCents: 150 })
    expect(planRepay(400, 250)).toEqual({ repayCents: 250, toBalanceCents: 0 })
    expect(planRepay(0, 250)).toEqual({ repayCents: 0, toBalanceCents: 250 })
  })
})
