import { CostInputError, formatCents, formatMicroDollars, microToCents, mulDivRound, parseDollarsToMicro } from "../micro"

describe("parseDollarsToMicro", () => {
  it("reads dollars exactly", () => {
    expect(parseDollarsToMicro("12")).toBe(1_200_000_000n)
    expect(parseDollarsToMicro("$1,200.50")).toBe(120_050_000_000n)
    expect(parseDollarsToMicro("2.2321")).toBe(223_210_000n)
    expect(parseDollarsToMicro("0")).toBe(0n)
    expect(parseDollarsToMicro(5)).toBe(500_000_000n)
  })
  it("refuses negatives, junk, too many decimals and empties", () => {
    expect(() => parseDollarsToMicro("-1")).toThrow(CostInputError)
    expect(() => parseDollarsToMicro("1.23456")).toThrow(CostInputError)
    expect(() => parseDollarsToMicro("abc")).toThrow(CostInputError)
    expect(() => parseDollarsToMicro("")).toThrow(CostInputError)
    expect(() => parseDollarsToMicro(null)).toThrow(CostInputError)
  })
})

describe("mulDivRound", () => {
  it("rounds half up and keeps sign symmetric", () => {
    expect(mulDivRound(1n, 1n, 2n)).toBe(1n)
    expect(mulDivRound(1n, 1n, 3n)).toBe(0n)
    expect(mulDivRound(2n, 1n, 3n)).toBe(1n)
    expect(mulDivRound(-1n, 1n, 2n)).toBe(-1n)
    expect(mulDivRound(5n, 3n, -2n)).toBe(-8n)
  })
  it("does not overflow doubles", () => {
    expect(mulDivRound(9_000_000_000_000n, 9_000_000_000_000n, 3_000_000_000_000n)).toBe(27_000_000_000_000n)
  })
})

describe("formatting", () => {
  it("converts micro-cents to cents once, half up", () => {
    expect(microToCents(500_000)).toBe(1)
    expect(microToCents(499_999)).toBe(0)
    expect(microToCents(12_345_000_000)).toBe(12_345)
  })
  it("formats", () => {
    expect(formatCents(123456)).toBe("1,234.56")
    expect(formatCents(-5)).toBe("-0.05")
    expect(formatMicroDollars(223_210_000)).toBe("2.2321")
    expect(formatMicroDollars(1_200_000_000)).toBe("12.00")
  })
})
