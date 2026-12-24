import { proposeMatches, type AwaitingPayment } from "../lib/propose-matches"

const awaiting: AwaitingPayment[] = [
  { payment_id: "pay_a", order_id: "order_a", display_id: 1, reference: "RF-7K2Q", amount_cents: 5498 },
  { payment_id: "pay_b", order_id: "order_b", display_id: 2, reference: "RF-9XMA", amount_cents: 2000 },
  { payment_id: "pay_c", order_id: "order_c", display_id: 3, reference: "RF-3CDE", amount_cents: 2000 },
  { payment_id: "pay_d", order_id: "order_d", display_id: 4, reference: "RF-4FGH", amount_cents: 7550 },
]

describe("propose Cash App matches from a pasted statement (audit F8)", () => {
  it("matches reference and amount exactly", () => {
    const [p] = proposeMatches("Oct 18  sender  +$54.98  note: rf-7k2q", awaiting)
    expect(p).toMatchObject({ match: "exact", payment_ids: ["pay_a"], amount_cents: 5498, reference: "RF-7K2Q" })
  })

  it("flags a reference whose amount is not what is owed, and never calls it exact", () => {
    const [p] = proposeMatches("+$50.00 RF-7K2Q", awaiting)
    expect(p).toMatchObject({ match: "reference_amount_differs", payment_ids: [] })
  })

  it("never proposes by amount alone, even for a unique amount", () => {
    expect(proposeMatches("+$75.50 from someone", awaiting)[0]).toMatchObject({ match: "ambiguous", payment_ids: [] })
    expect(proposeMatches("+$20.00 someone", awaiting)[0]).toMatchObject({ match: "ambiguous", payment_ids: [] })
    expect(proposeMatches("+$11.11 someone", awaiting)[0]).toMatchObject({ match: "ambiguous", payment_ids: [] })
  })

  it("skips blank and unrelated lines and reads thousands separators", () => {
    const out = proposeMatches("\nthanks for shopping\n\n+$1,234.50 RF-4FGH", awaiting)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ line: 4, amount_cents: 123450, match: "reference_amount_differs" })
  })

  it("never matches by amount when the line names a reference that is not awaiting (paid or canceled)", () => {
    const [p] = proposeMatches("+$75.50 RF-ABCD", awaiting)
    expect(p).toMatchObject({ match: "unknown_reference", payment_ids: [], reference: "RF-ABCD" })
  })

  it("does not guess when a line without a reference shows several amounts (running balance)", () => {
    const [p] = proposeMatches("Balance $1,200.00 payment $75.50", awaiting)
    expect(p).toMatchObject({ match: "multiple_amounts", payment_ids: [], amount_cents: null })
  })

  it("does not choose an amount from a multi-amount line even with a known reference", () => {
    const [p] = proposeMatches("Balance $1,200.00 +$54.98 RF-7K2Q", awaiting)
    expect(p).toMatchObject({ match: "multiple_amounts", amount_cents: null, payment_ids: [] })
  })

  it.each([
    "Balance $54.98 payment +$10.00 RF-7K2Q",
    "Payment +$10.00 RF-7K2Q Balance $54.98",
    "Balance $54.98 payment +$75.50 RF-7K2Q",
  ])("never proposes the owed balance as the received payment: %s", (statement) => {
    expect(proposeMatches(statement, awaiting)[0]).toMatchObject({
      match: "multiple_amounts", amount_cents: null, payment_ids: [], reference: "RF-7K2Q",
    })
  })

  it.each([
    "-$75.50 RF-4FGH", "$-75.50 RF-4FGH", "-75.50 RF-4FGH",
    "($75.50) RF-4FGH", "RF-4FGH (75.50)", "RF-4FGH ($75.50)",
    "debit +$75.50 RF-4FGH", "sent +$75.50 RF-4FGH", "paid +$75.50 RF-4FGH",
    "outgoing +$75.50 RF-4FGH", "payment to vendor +$75.50 RF-4FGH",
    "$75.50 RF-4FGH", "75.50 RF-4FGH", "+$-75.50 RF-4FGH",
    "--$75.50 RF-4FGH", "++$75.50 RF-4FGH", "+-$75.50 RF-4FGH",
    "\uff08+$75.50\uff09 RF-4FGH",
    "\u207b+$75.50 RF-4FGH", "\uff0b+$75.50 RF-4FGH",
    "−$75.50 RF-4FGH", "-$ 75.50 RF-4FGH", "75.50- RF-4FGH",
  ])("leaves uncertain or outgoing direction to staff: %s", (line) => {
    expect(proposeMatches(line, awaiting)[0]).toMatchObject({ match: "ambiguous", payment_ids: [] })
  })

  it.each([
    "RF-7K2Q RF-ABCD +$54.98", "RF-ABCD RF-7K2Q +$54.98",
    "RF-7K2Q RF-4FGH +$54.98", "RF-7K2Q RF-7K2Q +$54.98",
    "RF-ABCO +$75.50", "RF-7K2Q RF-ABCO +$54.98",
    "RF-7K2QX! +$54.98", "RF-7K2Q_extra +$54.98", "RF- +$75.50",
    "RF-7K2 +$54.98", "RF-7K2Q23456 +$54.98", "RF_7K2Q +$54.98",
    "RF 7K2Q +$54.98", "RF-7K2Q/ABCO +$54.98",
  ])("requires exactly one whole, well-formed reference: %s", (line) => {
    expect(proposeMatches(line, awaiting)[0]).toMatchObject({ payment_ids: [] })
  })

  it.each([
    "+$54.98 +$54.98 RF-7K2Q", "+$54.98 $20.00 RF-7K2Q",
    "+$54.98e2 RF-7K2Q", "+$54.98USD RF-7K2Q", "+$54.98 $ RF-7K2Q",
    "+$54.98 DR RF-7K2Q", "negative +$54.98 RF-7K2Q", "balance 100 +$54.98 RF-7K2Q",
    "+$54.980 RF-7K2Q", "+$54,98 RF-7K2Q", "+$54.98.00 RF-7K2Q",
  ])("refuses repeated or malformed monetary amounts: %s", (line) => {
    expect(proposeMatches(line, awaiting)[0].payment_ids).toEqual([])
  })

  it("requires a unique open order, never a dangling or duplicated awaiting reference", () => {
    expect(proposeMatches("+$54.98 RF-7K2Q", [{ ...awaiting[0], order_id: null }])[0].payment_ids).toEqual([])
    expect(proposeMatches("+$54.98 RF-7K2Q", [awaiting[0], { ...awaiting[0], payment_id: "pay_other" }])[0].payment_ids).toEqual([])
  })

  it("is read-only: the module exports nothing that writes", () => {
    const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "lib", "propose-matches.ts"), "utf8") as string
    expect(src).not.toMatch(/capturePayment|Workflow|\.create|\.update|\.delete/)
  })
})
