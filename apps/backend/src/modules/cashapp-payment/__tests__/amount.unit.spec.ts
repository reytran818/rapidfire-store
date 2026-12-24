import { BigNumber } from "@medusajs/framework/utils"
import {
  centsToDecimal,
  checkReceivedAmount,
  formatUsdCents,
  medusaAmountToCents,
  parseAmountToCents,
} from "../lib/amount"

describe("amounts", () => {
  it("parses what staff type into cents", () => {
    expect(parseAmountToCents("54.98")).toBe(5498)
    expect(parseAmountToCents("$54.98")).toBe(5498)
    expect(parseAmountToCents("54.9")).toBe(5490)
    expect(parseAmountToCents("54")).toBe(5400)
    expect(parseAmountToCents("1,054.98")).toBe(105498)
    expect(parseAmountToCents(54.98)).toBe(5498)
    expect(parseAmountToCents("54.987")).toBeUndefined()
    expect(parseAmountToCents("-5")).toBeUndefined()
    expect(parseAmountToCents("abc")).toBeUndefined()
    expect(parseAmountToCents("")).toBeUndefined()
    expect(parseAmountToCents(null)).toBeUndefined()
  })

  it("converts Medusa amounts without float drift", () => {
    expect(medusaAmountToCents(0.1 + 0.2)).toBe(30)
    expect(medusaAmountToCents("54.98")).toBe(5498)
    expect(medusaAmountToCents(new BigNumber("112.10"))).toBe(11210)
    expect(medusaAmountToCents({ value: "19.99" })).toBe(1999)
    expect(() => medusaAmountToCents(undefined)).toThrow()
  })

  it("formats cents", () => {
    expect(centsToDecimal(5498)).toBe("54.98")
    expect(centsToDecimal(5)).toBe("0.05")
    expect(formatUsdCents(105498)).toBe("$1,054.98")
  })

  describe("received amount check", () => {
    it("accepts the exact amount", () => {
      expect(checkReceivedAmount(5498, "54.98")).toEqual({
        ok: true,
        expected_cents: 5498,
        received_cents: 5498,
      })
      expect(checkReceivedAmount(5490, "$54.9").ok).toBe(true)
    })

    it("refuses over- and underpayments, even by a cent", () => {
      expect(checkReceivedAmount(5498, "54.97")).toMatchObject({ ok: false, reason: "mismatch" })
      expect(checkReceivedAmount(5498, "54.99")).toMatchObject({ ok: false, reason: "mismatch" })
      expect(checkReceivedAmount(5498, "57.73")).toMatchObject({
        ok: false,
        reason: "mismatch",
        received_cents: 5773,
      })
    })

    it("refuses input that is not an amount", () => {
      expect(checkReceivedAmount(5498, "")).toMatchObject({ ok: false, reason: "invalid" })
      expect(checkReceivedAmount(5498, "paid")).toMatchObject({ ok: false, reason: "invalid" })
      expect(checkReceivedAmount(5498, undefined)).toMatchObject({ ok: false, reason: "invalid" })
    })
  })
})
