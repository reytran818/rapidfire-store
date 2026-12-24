import { MathBN } from "@medusajs/framework/utils"
import { planWholeCentRefund } from "../refund-payment"

const bn = (value: string) => MathBN.convert(value)
const plan = (remaining: string, amount: number) => planWholeCentRefund(bn(remaining), amount)

describe("one exact remaining balance for the over-refund check and the settle rule", () => {
  it("two captures of 10.004: entering 20.01 refunds the exact 20.008", () => {
    expect(plan("20.008", 20.01)).toEqual({ refund_amount: "20.008", ceiling_cents: 2001 })
  })

  it("two captures of 10.004: 20.00 is refused with the amount to enter", () => {
    expect(plan("20.008", 20)).toEqual({ refused: expect.stringContaining("Enter 20.01") })
  })

  it("refuses anything above the exact balance rounded once, naming the amount", () => {
    expect(plan("20.008", 20.02)).toEqual({ refused: expect.stringContaining("Enter 20.01") })
    expect(plan("0", 0.01)).toEqual({ refused: "You cannot refund more than what is captured on the payment" })
  })

  it("a pre-existing 0.002 residue is settled exactly by entering 0.01", () => {
    expect(plan("0.002", 0.01)).toEqual({ refund_amount: "0.002", ceiling_cents: 1 })
    expect(plan("0.002", 0.02)).toEqual({ refused: expect.stringContaining("Enter 0.01") })
  })

  it("keeps the round-8 cases", () => {
    expect(plan("23.382", 23.38)).toEqual({ refund_amount: "23.382", ceiling_cents: 2338 })
    expect(plan("23.386", 23.38)).toEqual({ refused: expect.stringContaining("Enter 23.39") })
    expect(plan("23.386", 23.39)).toEqual({ refund_amount: "23.386", ceiling_cents: 2339 })
  })

  it("leaves an ordinary partial refund exact", () => {
    expect(plan("20.008", 19.99)).toEqual({ refund_amount: 19.99, ceiling_cents: 2001 })
    expect(plan("0.018", 0.01)).toEqual({ refused: expect.stringContaining("Enter 0.02") })
    expect(plan("0.018", 0.02)).toEqual({ refund_amount: "0.018", ceiling_cents: 2 })
  })

  it("from any positive exact balance, entering the ceiling ends it at exactly zero", () => {
    let seed = 7
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const balances = ["0.001", "0.004", "0.005", "0.0049", "0.0099", "0.01", "0.015", "1.005", "20.008", "23.382", "23.386"]
    for (let i = 0; i < 2000; i++) balances.push((Math.floor(next() * 5_000_000) / 100_000 + 0.00001).toFixed(5))
    for (const remaining of balances) {
      const probe = plan(remaining, 0.01)
      const ceiling = "refused" in probe ? Number(/Enter (\d+\.\d\d)/.exec(probe.refused)![1]) : null
      const cents = ceiling ?? (probe as { ceiling_cents: number }).ceiling_cents / 100
      const result = plan(remaining, Number(cents.toFixed(2)))
      expect(result).toHaveProperty("refund_amount")
      const left = MathBN.sub(bn(remaining), (result as { refund_amount: string | number }).refund_amount)
      expect([remaining, MathBN.eq(left, 0)]).toEqual([remaining, true])
      // One cent above the ceiling is always refused.
      expect(plan(remaining, Number((cents + 0.01).toFixed(2)))).toHaveProperty("refused")
    }
  })

  it("settles a 20-decimal capture with its exact remainder as a string, never a rounded float", () => {
    expect(plan("28.97000000000000000001", 28.97)).toEqual({ refund_amount: "28.97000000000000000001", ceiling_cents: 2897 })
    expect(plan("26.33333333333333333333", 26.33)).toEqual({ refund_amount: "26.33333333333333333333", ceiling_cents: 2633 })
    for (const remaining of ["28.97000000000000000001", "26.33333333333333333333", "0.00000000000000000001"]) {
      const cents = remaining.startsWith("0.") ? 0.01 : Number(Number(remaining).toFixed(2))
      const result = plan(remaining, cents) as { refund_amount: string }
      expect(MathBN.eq(MathBN.sub(bn(remaining), result.refund_amount), 0)).toBe(true)
    }
  })
})
