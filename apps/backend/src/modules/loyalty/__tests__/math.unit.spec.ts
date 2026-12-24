import {
  dollarsToCents,
  pointsFromCents,
  resolveDeltas,
  wholePointsMirror,
} from "../lib/math"

describe("loyalty math (store_credit_cents is canonical)", () => {
  it("converts dollars with cents to integer cents without float drift", () => {
    expect(dollarsToCents(12.34)).toBe(1234)
    expect(dollarsToCents(0.29)).toBe(29)
    expect(dollarsToCents(84.67)).toBe(8467)
    expect(dollarsToCents(0)).toBe(0)
  })

  it("derives points from credit: 1 point = $1, cents kept", () => {
    expect(pointsFromCents(1234)).toBe(12.34)
    expect(pointsFromCents(8467)).toBe(84.67)
    expect(pointsFromCents(0)).toBe(0)
    // points * 100 always gives the credit back, so the two cannot disagree
    for (const cents of [1, 38, 131, 1844, 8467, 123456]) {
      expect(Math.round(pointsFromCents(cents) * 100)).toBe(cents)
    }
  })

  it("keeps a whole-point mirror that matches Postgres ROUND()", () => {
    expect(wholePointsMirror(1844)).toBe(18)
    expect(wholePointsMirror(260)).toBe(3)
    expect(wholePointsMirror(50)).toBe(1)
    expect(wholePointsMirror(49)).toBe(0)
    expect(wholePointsMirror(-50)).toBe(-1)
  })

  it("resolves adjustments from credit, points, or both when they agree", () => {
    expect(resolveDeltas({ delta_credit_cents: 1234 })).toEqual({ credit: 1234, pointsMirror: 12 })
    expect(resolveDeltas({ delta_points: 12.34 })).toEqual({ credit: 1234, pointsMirror: 12 })
    expect(resolveDeltas({ delta_points: 5, delta_credit_cents: 500 })).toEqual({ credit: 500, pointsMirror: 5 })
    expect(resolveDeltas({})).toEqual({ credit: 0, pointsMirror: 0 })
  })

  it("rejects disagreeing or non-finite deltas", () => {
    expect(() => resolveDeltas({ delta_points: 5, delta_credit_cents: 499 })).toThrow(/disagree/)
    expect(() => resolveDeltas({ delta_credit_cents: Number.NaN })).toThrow(/number/)
  })
})
