import { MathBN } from "@medusajs/framework/utils"
import { exactRemaining, paymentRefundCeilingCents, refundCeilingCents } from "../lib/refund-ceiling"
import { planWholeCentRefund } from "../../../workflows/loyalty/refund-payment"

const rows = (...amounts: Array<number | string>) => amounts.map((amount) =>
  typeof amount === "string" ? { amount: Number(amount), raw_amount: { value: amount, precision: 20 } } : { amount })

describe("refund ceiling shared by the server and the admin Refund form", () => {
  it("sums exact amounts before rounding once", () => {
    expect(exactRemaining(rows(10.004, 10.004), [])).toBe("20.00800000000000000000")
    expect(paymentRefundCeilingCents({ captures: rows(10.004, 10.004) })).toBe(2001)
    expect(paymentRefundCeilingCents({ captures: rows(10.004, 10.004), refunds: rows(19.99) })).toBe(2)
  })

  it("allows 0.01 for a positive residue under half a cent and 0 when settled", () => {
    expect(paymentRefundCeilingCents({ captures: rows(10.002), refunds: rows(10) })).toBe(1)
    expect(paymentRefundCeilingCents({ captures: rows("23.382"), refunds: rows("23.38", "0.002") })).toBe(0)
    expect(refundCeilingCents("-0.004")).toBe(0)
  })

  it("keeps whole-cent payments unchanged", () => {
    expect(paymentRefundCeilingCents({ captures: rows(100), refunds: rows(25.5) })).toBe(7450)
    expect(paymentRefundCeilingCents({ captures: rows(100), refunds: rows(100) })).toBe(0)
  })

  it("reads raw_amount before the rounded amount and handles exponent strings", () => {
    expect(exactRemaining([{ amount: 0, raw_amount: { value: "1e-3" } }], [])).toBe("0.00100000000000000000")
    expect(paymentRefundCeilingCents({ captures: [{ amount: 10, raw_amount: { value: "10.006" } }] })).toBe(1001)
  })

  it("sees a 20-decimal residue that a float or a 12-decimal scale would drop", () => {
    expect(exactRemaining(rows("28.97000000000000000001"), rows("28.97"))).toBe("0.00000000000000000001")
    expect(paymentRefundCeilingCents({ captures: rows("28.97000000000000000001"), refunds: rows("28.97") })).toBe(1)
    expect(exactRemaining([{ raw_amount: { value: "2.897000000000000000001e1" } }], [])).toBe("28.97000000000000000001")
    expect(exactRemaining([{ raw_amount: { value: "1e-20" } }], [])).toBe("0.00000000000000000001")
    expect(paymentRefundCeilingCents({ captures: rows("26.33333333333333333333") })).toBe(2633)
  })

  it("matches the server's ceiling for the same rows", () => {
    const cases: Array<[Array<number | string>, Array<number | string>]> = [
      [[10.004, 10.004], []], [[10.004, 10.004], [19.99]], [[10.002], [10]], [["23.386"], []], [[100], [99.995]], [["28.97000000000000000001"], ["28.97"]], [["26.33333333333333333333"], []],
    ]
    for (const [captures, refunds] of cases) {
      const form = paymentRefundCeilingCents({ captures: rows(...captures), refunds: rows(...refunds) })
      const remaining = MathBN.sub(
        captures.reduce<ReturnType<typeof MathBN.convert>>((sum, value) => MathBN.add(sum, MathBN.convert(String(value))), MathBN.convert(0)),
        refunds.reduce<ReturnType<typeof MathBN.convert>>((sum, value) => MathBN.add(sum, MathBN.convert(String(value))), MathBN.convert(0)),
      )
      const plan = planWholeCentRefund(remaining, form / 100)
      expect(plan).toMatchObject({ ceiling_cents: form })
    }
  })
})
