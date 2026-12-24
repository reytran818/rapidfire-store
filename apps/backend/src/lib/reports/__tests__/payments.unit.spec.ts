import { NO_MONEY_DETAIL, type OrderFact, type ReportParams } from "../types"
import { buildPaymentRows, loadPaymentRows, loadPaymentsCsv, paymentsCsv, PAYMENTS_SQL, paymentWindow } from "../payments"
import { summarize } from "../summarize"

// Review finding 4: every payment row carries `counted` (yes, or no with the reason) so the file can be read against the
// Days CSV of the same basis. Rows are never dropped.
describe("payments CSV: the counted column", () => {
  const placed: ReportParams = { from: "2026-10-01", to: "2026-10-31", include_legacy: true, exclude_testers: true, basis: "placed" }
  const cash: ReportParams = { ...placed, from: "2026-11-01", to: "2026-11-30", basis: "cash" }

  it("placed basis: a payment on a canceled order is not counted, and the reason says so", () => {
    const rows = buildPaymentRows([sqlRow({ refunds: [] })], [fact({ status: "canceled" })], placed)
    expect(rows.map((r) => r.counted)).toEqual(["no: order canceled"])
  })

  it("placed basis: a refund that takes the order past its total is marked not counted, the row is kept", () => {
    const row = sqlRow({
      captures: [{ id: "capt_1", at: "2026-10-31T12:00:00Z", amount: "100.00" }],
      refunds: [
        { id: "ref_a", at: "2026-11-02T12:00:00Z", amount: "60.00" },
        { id: "ref_b", at: "2026-11-03T12:00:00Z", amount: "60.00" },
      ],
    })
    const rows = buildPaymentRows([row], [fact()], placed)
    expect(rows.map((r) => [r.row_type, r.refund_id, r.refund_cents, r.counted])).toEqual([
      ["payment", "", 0, "yes"],
      ["refund", "ref_a", 6000, "yes"],
      ["refund", "ref_b", 6000, "part: refund above order total (40.00 of 60.00 counted)"],
    ])
  })

  it("placed basis: a refund that straddles the order total says how much of it is counted", () => {
    const row = sqlRow({
      captures: [{ id: "capt_1", at: "2026-10-31T12:00:00Z", amount: "100.00" }],
      refunds: [
        { id: "ref_a", at: "2026-11-02T12:00:00Z", amount: "60.00" },
        { id: "ref_b", at: "2026-11-03T12:00:00Z", amount: "60.00" },
      ],
    })
    const rows = buildPaymentRows([row], [fact()], placed).filter((r) => r.row_type === "refund")
    expect(rows.map((r) => r.counted)).toEqual(["yes", "part: refund above order total (40.00 of 60.00 counted)"])
  })

  it("placed basis: a refund wholly above the total is not counted", () => {
    const row = sqlRow({
      captures: [{ id: "capt_1", at: "2026-10-31T12:00:00Z", amount: "100.00" }],
      refunds: [
        { id: "ref_a", at: "2026-11-02T12:00:00Z", amount: "100.00" },
        { id: "ref_b", at: "2026-11-03T12:00:00Z", amount: "5.00" },
      ],
    })
    const rows = buildPaymentRows([row], [fact()], placed).filter((r) => r.row_type === "refund")
    expect(rows.map((r) => r.counted)).toEqual(["yes", "no: refund above order total"])
  })

  it("cash basis: every row is counted, and the yes amounts tie to the cash Days figures, canceled orders included", () => {
    const canceledPaid = fact({
      id: "order_c",
      number: "2001",
      status: "canceled",
      captures: [{ at: "2026-11-03T18:00:00.000Z", day: "2026-11-03", cents: 5000 }],
      refunds: [{ at: "2026-11-04T18:00:00.000Z", day: "2026-11-04", cents: 5000 }],
      refunded_cents: 5000,
    })
    const sqlRows = [sqlRow({
      order_id: "order_c",
      captures: [{ id: "capt_c", at: "2026-11-03T18:00:00Z", amount: "50.00" }],
      refunds: [{ id: "ref_c", at: "2026-11-04T18:00:00Z", amount: "50.00" }],
      cashapp_txn_id: null,
    })]
    const rows = buildPaymentRows(sqlRows, [canceledPaid], cash)
    expect(rows.map((r) => r.counted)).toEqual(["yes", "yes"])
    const days = summarize([canceledPaid], cash).counted
    expect(rows.filter((r) => r.row_type === "payment" && r.counted === "yes").reduce((t, r) => t + r.amount_cents, 0)).toBe(days.gross_cents)
    expect(rows.filter((r) => r.row_type === "refund" && r.counted === "yes").reduce((t, r) => t + r.refund_cents, 0)).toBe(days.refunded_cents)
  })

  it("the CSV has the column, in every row", () => {
    const csv = paymentsCsv(buildPaymentRows([sqlRow({ refunds: [] })], [fact({ status: "canceled" })], placed), placed, "2026-11-10T00:00:00.000Z")
    const [head, line] = csv.replace("﻿", "").trim().split("\r\n")
    const cols = head.split(",")
    expect(cols).toContain("counted")
    expect(line.split(",")[cols.indexOf("counted")]).toBe("no: order canceled")
  })
})

const fact = (over: Partial<OrderFact> = {}): OrderFact => ({
  id: "order_1",
  number: "1001",
  placed_at: "2026-10-30T20:00:00.000Z",
  day: "2026-10-30",
  status: "pending",
  paid: true,
  total_cents: 10_000,
  refunded_cents: 0,
  ...NO_MONEY_DETAIL,
  method: "cash_app",
  buyer_key: "e:someone@example.com",
  legacy: false,
  tester: false,
  first_order: true,
  ...over,
})
const sqlRow = (over: Record<string, unknown> = {}) => ({
  order_id: "order_1",
  payment_id: "pay_1",
  provider_id: "pp_cashapp_default",
  captured_at: "2026-11-02T18:00:00Z",
  captures: [{ id: "capt_1", at: "2026-11-02T18:00:00Z", amount: "100.00" }],
  refunds: [{ id: "ref_1", at: "2026-11-05T18:00:00Z", amount: "10.00" }],
  cashapp_txn_id: "TXN123",
  marked_paid_by: "user_staff1",
  marked_paid_at: "2026-11-02T18:00:05Z",
  crypto_chain: null,
  crypto_tx_hash: null,
  ...over,
})
const nov: ReportParams = { from: "2026-11-01", to: "2026-11-30", include_legacy: true, exclude_testers: true, basis: "cash" }
const oct: ReportParams = { ...nov, from: "2026-10-01", to: "2026-10-31" }

describe("payment-level rows", () => {
  it("cash basis: a payment placed on the 30th and captured on the 2nd, and its refund, land in November on their own days", () => {
    const rows = buildPaymentRows([sqlRow()], [fact()], nov)
    expect(rows.map((r) => [r.booking_day, r.row_type, r.amount_cents, r.refund_cents])).toEqual([
      ["2026-11-02", "payment", 10_000, 0],
      ["2026-11-05", "refund", 0, 1_000],
    ])
    expect(buildPaymentRows([sqlRow()], [fact()], oct)).toEqual([])
  })

  it("placed basis: both rows follow the order's placement day", () => {
    const rows = buildPaymentRows([sqlRow()], [fact()], { ...oct, basis: "placed" })
    expect(rows.map((r) => r.booking_day)).toEqual(["2026-10-30", "2026-10-30"])
  })

  it("carries the Cash App txn id and who and when marked it paid, and nothing about the buyer", () => {
    const csv = paymentsCsv(buildPaymentRows([sqlRow()], [fact()], nov), nov, "2026-11-10T00:00:00.000Z")
    const [head, pay, refund] = csv.replace("﻿", "").trim().split("\r\n")
    const cols = head.split(",")
    const p = pay.split(",")
    expect(p[cols.indexOf("cashapp_txn_id")]).toBe("TXN123")
    expect(p[cols.indexOf("marked_paid_by")]).toBe("user_staff1")
    expect(p[cols.indexOf("marked_paid_at")]).toBe("2026-11-02T18:00:05.000Z")
    expect(p[cols.indexOf("amount")]).toBe("100.00")
    expect(refund.split(",")[cols.indexOf("refund_amount")]).toBe("10.00")
    expect(refund.split(",")[cols.indexOf("refunded_at")]).toBe("2026-11-05T18:00:00.000Z")
    expect(cols).toContain("generated_at")
    expect(csv).not.toContain("someone@example.com")
  })

  it("shows crypto chain and hash only when the query supplied them (verified payments)", () => {
    const row = sqlRow({ provider_id: "pp_crypto_default", cashapp_txn_id: null, refunds: [], crypto_chain: "ethereum", crypto_tx_hash: "0xabc" })
    const [r] = buildPaymentRows([row], [fact({ method: "crypto" })], nov)
    expect(r).toMatchObject({ method: "Crypto", crypto_chain: "ethereum", crypto_tx_hash: "0xabc" })
    expect(PAYMENTS_SQL).toMatch(/status in \('verified', 'completed'\)/)
  })

  it("leaves out testers, drafts, unpaid payments and (when asked) imported orders", () => {
    const rows = [sqlRow({ order_id: "t" }), sqlRow({ order_id: "d" }), sqlRow({ order_id: "u", captures: [], refunds: [] }), sqlRow({ order_id: "l" })]
    const facts = [fact({ id: "t", tester: true }), fact({ id: "d", status: "draft" }), fact({ id: "u" }), fact({ id: "l", legacy: true, captured_at: "2026-11-02T18:00:00.000Z", captures: [{ at: "2026-11-02T18:00:00.000Z", day: "2026-11-02", cents: 10_000 }] })]
    expect(buildPaymentRows(rows, facts, nov).map((r) => r.order)).toEqual(["1001"])
    expect(buildPaymentRows(rows, facts, { ...nov, include_legacy: false })).toEqual([])
  })

  it("an imported order's refund comes from the order record, once, flagged when its amount is unknown", () => {
    const f = fact({
      legacy: true,
      captured_at: "2026-11-02T18:00:00.000Z",
      captures: [{ at: "2026-11-02T18:00:00.000Z", day: "2026-11-02", cents: 10_000 }],
      refunds: [{ at: "2026-11-06T18:00:00.000Z", day: "2026-11-06", cents: 10_000 }],
      refunded_cents: 10_000,
      refund_unknown: true,
      refund_state: "full",
    })
    const rows = buildPaymentRows([sqlRow({ refunds: [], captures: [{ id: "c", at: "2026-12-01T00:00:00Z", amount: "100.00" }] }), sqlRow({ payment_id: "pay_2", refunds: [] })], [f], nov)
    expect(rows.filter((r) => r.row_type === "refund")).toHaveLength(1)
    expect(rows.find((r) => r.row_type === "refund")).toMatchObject({ refund_unknown: true, refund_cents: 10_000 })
    expect(rows.find((r) => r.row_type === "payment")).toMatchObject({ booking_day: "2026-11-02", origin: "imported" })
  })

  it("guards every cell against spreadsheet formulas", () => {
    const csv = paymentsCsv(buildPaymentRows([sqlRow({ cashapp_txn_id: "=SUM(A1)", marked_paid_by: "@evil" })], [fact({ number: "+1" })], nov), nov)
    expect(csv).toContain("'=SUM(A1)")
    expect(csv).toContain("'@evil")
    expect(csv).toContain("'+1")
  })

  it("queries a UTC window wide enough for the Los Angeles days", () => {
    expect(paymentWindow({ from: "2026-11-01", to: "2026-11-30" })).toEqual({ lo: "2026-10-31T00:00:00Z", hi: "2026-12-02T00:00:00Z" })
  })

  it("has no jsonb question-mark operator in the SQL (only numbered bindings)", () => {
    expect(PAYMENTS_SQL.replace(/\?::timestamptz/g, "").replace(/between \? and \?/g, "")).not.toMatch(/\?/)
  })
})

// Review findings 2, 5 and 6 on the payments CSV.
describe("payments CSV: nothing dropped, every capture booked, the stamp is the read time", () => {
  it("finds an imported order refunded inside the range even when it was placed, paid and imported outside it", () => {
    expect(PAYMENTS_SQL).toMatch(/legacy_payment' ->> 'refunded_at_iso'\) between \? and \?/)
  })

  it("binds exactly one value per placeholder", async () => {
    const raw = jest.fn(async () => ({ rows: [] }))
    await loadPaymentRows({ raw } as never, { from: "2026-11-01", to: "2026-11-30" })
    const [sql, bindings] = raw.mock.calls[0] as unknown as [string, unknown[]]
    expect(bindings).toHaveLength((sql.match(/\?/g) ?? []).length)
  })

  it("never drops a payment row silently: a row whose order has no facts stops the export", () => {
    expect(() => buildPaymentRows([sqlRow({ order_id: "order_gone" })], [fact()], nov)).toThrow(/no order facts/)
  })

  it("books each capture on its own day, as the cash-basis summary does", () => {
    const row = sqlRow({
      captures: [
        { id: "capt_1", at: "2026-10-31T12:00:00Z", amount: "60.00" },
        { id: "capt_2", at: "2026-11-02T18:00:00Z", amount: "40.00" },
      ],
      refunds: [],
    })
    expect(buildPaymentRows([row], [fact()], nov).map((r) => [r.booking_day, r.amount_cents, r.captured_at])).toEqual([
      ["2026-11-02", 4000, "2026-11-02T18:00:00.000Z"],
    ])
    expect(buildPaymentRows([row], [fact()], oct).map((r) => [r.booking_day, r.amount_cents])).toEqual([["2026-10-31", 6000]])
    expect(buildPaymentRows([row], [fact()], { ...oct, basis: "placed" }).map((r) => [r.booking_day, r.amount_cents])).toEqual([
      ["2026-10-30", 6000],
      ["2026-10-30", 4000],
    ])
  })

  it("reads the rows first and the facts after them, and stamps the file with the time of that read", async () => {
    const order: string[] = []
    const csv = await loadPaymentsCsv(nov, {
      loadRows: async () => {
        order.push("rows")
        return [sqlRow()]
      },
      loadFacts: async () => {
        order.push("facts")
        return [fact()]
      },
      now: () => new Date("2026-11-10T09:00:00.000Z"),
    })
    expect(order).toEqual(["rows", "facts"])
    expect(csv).toContain("2026-11-10T09:00:00.000Z")
    expect(csv).toContain("2026-11-02,payment")
  })
})
