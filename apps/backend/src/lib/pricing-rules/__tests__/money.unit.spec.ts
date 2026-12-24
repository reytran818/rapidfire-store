import { allocateCents, amountToCents, centsToAmount, formatCents, percentOfCents, percentToBasisPoints } from "../money"

describe("amountToCents", () => {
  it("reads dollars, strings and BigNumber-like objects", () => {
    expect(amountToCents(12.99)).toBe(1299)
    expect(amountToCents("12.99")).toBe(1299)
    expect(amountToCents({ numeric: 4.5 })).toBe(450)
    expect(amountToCents(null)).toBe(0)
    expect(amountToCents(undefined)).toBe(0)
  })
  it("rounds half up on the decimal, not on float noise", () => {
    expect(amountToCents(28.335)).toBe(2834)
    expect(amountToCents(1.005)).toBe(101)
    expect(amountToCents(0.285)).toBe(29)
    expect(amountToCents(-0.285)).toBe(-29)
  })
})

describe("percentOfCents", () => {
  it("rounds half up to a whole cent", () => {
    expect(percentOfCents(1000, 5)).toBe(50)
    expect(percentOfCents(1099, 5)).toBe(55) // 54.95 -> 55
    expect(percentOfCents(1090, 5)).toBe(55) // 54.5 -> 55
    expect(percentOfCents(1089, 5)).toBe(54) // 54.45 -> 54
    expect(percentOfCents(3333, 5)).toBe(167) // 166.65 -> 167
    expect(percentOfCents(1, 5)).toBe(0)
  })
  it("handles fractional percents", () => {
    expect(percentToBasisPoints(2.5)).toBe(250)
    expect(percentOfCents(1000, 2.5)).toBe(25)
    expect(percentOfCents(999, 2.5)).toBe(25) // 24.975 -> 25
  })
  it("never goes negative or non-finite", () => {
    expect(percentOfCents(-100, 5)).toBe(0)
    expect(percentOfCents(1000, -5)).toBe(0)
    expect(percentOfCents(1000, Number.NaN)).toBe(0)
  })
})

describe("allocateCents", () => {
  it("always adds up to the total", () => {
    for (const [total, weights] of [
      [10000, [3333, 3333, 3334]],
      [1, [1, 1, 1]],
      [99, [10, 20, 30, 40]],
      [8500, [2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400]],
    ] as Array<[number, number[]]>) {
      const parts = allocateCents(total, weights)
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total)
      expect(parts.every((p) => p >= 0)).toBe(true)
    }
  })
  it("splits proportionally and breaks ties to the earlier entry", () => {
    expect(allocateCents(100, [1, 1, 1])).toEqual([34, 33, 33])
    expect(allocateCents(100, [1, 3])).toEqual([25, 75])
  })
  it("handles zero weights", () => {
    expect(allocateCents(10, [0, 0, 0])).toEqual([4, 3, 3])
    expect(allocateCents(5, [])).toEqual([])
  })
})

describe("formatting", () => {
  it("formats cents", () => {
    expect(formatCents(1234)).toBe("$12.34")
    expect(formatCents(5)).toBe("$0.05")
    expect(formatCents(-450)).toBe("-$4.50")
    expect(centsToAmount(1299)).toBe(12.99)
  })
})
