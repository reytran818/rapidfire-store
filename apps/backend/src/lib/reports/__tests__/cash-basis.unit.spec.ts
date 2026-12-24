import { dailyCsv, ordersCsv, paymentLabel } from "../csv"
import { summarize } from "../summarize"
import type { MoneyEvent, OrderFact, ReportParams } from "../types"

// Review finding 3: on the cash basis a flagged order whose money moved in the range is counted by the unknown-refund
// alert even when no refund is dated in the range (the amount is then unknown, so nothing shows in the money).
describe("cash basis: unknown refunds are counted for flagged orders captured in the range", () => {
  const flagged = (over: Partial<OrderFact> = {}) =>
    order({
      legacy: true,
      refund_unknown: true,
      refund_state: "full",
      refunded_cents: 10_000,
      captures: [ev("2026-11-02T18:00:00.000Z", 10_000, "2026-11-02")],
      captured_at: "2026-11-02T18:00:00.000Z",
      ...over,
    })

  it("counts the flagged order as unknown in the range it was captured", () => {
    expect(summarize([flagged()], nov).refunds).toEqual({ orders: 0, cents: 0, unknown_orders: 1, unknown_cents: 0 })
  })

  it("counts a flagged order in one range only when it has a record-dated and a later staff refund", () => {
    const o = flagged({
      captures: [ev("2026-10-02T18:00:00.000Z", 10_000, "2026-10-02")],
      refunds: [ev("2026-10-05T18:00:00.000Z", 9_000, "2026-10-05"), ev("2026-11-05T18:00:00.000Z", 1_000, "2026-11-05")],
    })
    expect(summarize([o], oct).refunds.unknown_orders).toBe(1)
    const n = summarize([o], nov).refunds
    expect(n.unknown_orders).toBe(0)
    expect(n.unknown_cents).toBe(0)
    expect(n.cents).toBe(1_000)
  })

  it("counts a flagged order once: captured in October, refunded in November is the November count", () => {
    const o = flagged({
      captures: [ev("2026-10-02T18:00:00.000Z", 10_000, "2026-10-02")],
      refunds: [ev("2026-11-05T18:00:00.000Z", 10_000, "2026-11-05")],
    })
    expect(summarize([o], oct).refunds.unknown_orders).toBe(0)
    expect(summarize([o], nov).refunds.unknown_orders).toBe(1)
  })

  it("does not count it in a range where nothing about it moved", () => {
    expect(summarize([flagged()], { ...oct, from: "2026-09-01", to: "2026-09-30" }).refunds.unknown_orders).toBe(0)
  })
})

let n = 0
const ev = (at: string, cents: number, day: string): MoneyEvent => ({ at, cents, day })
const order = (over: Partial<OrderFact> = {}): OrderFact => ({
  id: `order_${++n}`,
  number: String(2000 + n),
  placed_at: "2026-10-30T20:00:00.000Z",
  day: "2026-10-30",
  status: "pending",
  paid: true,
  total_cents: 10_000,
  refunded_cents: 0,
  captured_at: null,
  refunded_at: null,
  captures: [],
  refunds: [],
  refund_unknown: false,
  refund_state: "none",
  items_cents: 0,
  shipping_cents: 0,
  tax_cents: 0,
  store_credit_cents: 0,
  pm_discount_cents: 0,
  pm_fee_cents: 0,
  method: "cash_app",
  buyer_key: `c:${n}`,
  legacy: false,
  tester: false,
  first_order: true,
  promotion_discount_cents: 0,
  payment_discount_cents: 0,
  ...over,
})
const oct: ReportParams = { from: "2026-10-01", to: "2026-10-31", include_legacy: true, exclude_testers: true, basis: "cash" }
const nov: ReportParams = { ...oct, from: "2026-11-01", to: "2026-11-30" }

// Placed on the 30th, marked paid on the 2nd, $10 refunded on the 5th.
const crossMonth = order({
  captured_at: "2026-11-02T18:00:00.000Z",
  captures: [ev("2026-11-02T18:00:00.000Z", 10_000, "2026-11-02")],
  refunded_cents: 1_000,
  refunded_at: "2026-11-05T18:00:00.000Z",
  refunds: [ev("2026-11-05T18:00:00.000Z", 1_000, "2026-11-05")],
  refund_state: "partial",
})

describe("cash basis", () => {
  it("books a capture on its own day, not the placement day, across a month end", () => {
    expect(summarize([crossMonth], oct).counted).toMatchObject({ orders: 0, gross_cents: 0, revenue_cents: 0 })
    const s = summarize([crossMonth], nov)
    expect(s.counted).toMatchObject({ orders: 1, gross_cents: 10_000, refunded_cents: 1_000, revenue_cents: 9_000 })
    expect(s.days.find((d) => d.day === "2026-11-02")).toMatchObject({ orders: 1, gross_cents: 10_000, revenue_cents: 10_000 })
  })

  it("books a refund on the day it was made, so an old month does not change", () => {
    const s = summarize([crossMonth], nov)
    const d5 = s.days.find((d) => d.day === "2026-11-05")
    expect(d5).toMatchObject({ orders: 0, refunded_cents: 1_000, revenue_cents: -1_000 })
    expect(s.days.reduce((t, d) => t + d.revenue_cents, 0)).toBe(s.counted.revenue_cents)
  })

  it("a refund in a later month than the capture still lands in the later month only", () => {
    const placedOct = order({
      captures: [ev("2026-10-31T16:00:00.000Z", 5_000, "2026-10-31")],
      captured_at: "2026-10-31T16:00:00.000Z",
      refunds: [ev("2026-11-03T16:00:00.000Z", 5_000, "2026-11-03")],
      refunded_cents: 5_000,
      refunded_at: "2026-11-03T16:00:00.000Z",
      refund_state: "full",
    })
    expect(summarize([placedOct], oct).counted).toMatchObject({ gross_cents: 5_000, refunded_cents: 0, revenue_cents: 5_000 })
    expect(summarize([placedOct], nov).counted).toMatchObject({ gross_cents: 0, refunded_cents: 5_000, revenue_cents: -5_000 })
  })

  it("keeps the placed basis unchanged by default", () => {
    const s = summarize([crossMonth], { ...oct, basis: undefined })
    expect(s.options.basis).toBe("placed")
    expect(s.counted).toMatchObject({ orders: 1, gross_cents: 10_000, refunded_cents: 1_000, revenue_cents: 9_000 })
  })

  it("books an order canceled after payment as money in and money out", () => {
    const canceled = order({
      status: "canceled",
      captures: [ev("2026-10-12T16:00:00.000Z", 4_000, "2026-10-12")],
      refunds: [ev("2026-10-13T16:00:00.000Z", 4_000, "2026-10-13")],
      refunded_cents: 4_000,
    })
    expect(summarize([canceled], oct).counted).toMatchObject({ gross_cents: 4_000, refunded_cents: 4_000, revenue_cents: 0 })
  })

  it("ignores orders with no capture, drafts, testers and (when asked) imported orders", () => {
    const cap = [ev("2026-10-12T16:00:00.000Z", 1_000, "2026-10-12")]
    const facts = [
      order({ captures: [], paid: false }),
      order({ status: "draft", captures: cap }),
      order({ tester: true, captures: cap }),
      order({ legacy: true, captures: cap }),
      order({ captures: cap }),
    ]
    expect(summarize(facts, oct).counted.orders).toBe(2)
    expect(summarize(facts, { ...oct, include_legacy: false }).counted.orders).toBe(1)
  })

  it("splits a day-boundary capture on the Los Angeles day (the event day, not UTC)", () => {
    // 2026-11-01T06:30Z is 23:30 on Oct 31 in Los Angeles (PDT)
    const late = order({ captures: [ev("2026-11-01T06:30:00.000Z", 2_000, "2026-10-31")] })
    expect(summarize([late], oct).counted.gross_cents).toBe(2_000)
    expect(summarize([late], nov).counted.gross_cents).toBe(0)
  })
})

describe("money split and labels", () => {
  const split = { items_cents: 9_000, shipping_cents: 1_299, tax_cents: 150, store_credit_cents: 500, pm_discount_cents: 0, pm_fee_cents: 450 }
  it("sums the split into the summary and each day (placed basis)", () => {
    const a = order({ ...split, day: "2026-10-10", total_cents: 10_249 })
    const b = order({ ...split, day: "2026-10-11", total_cents: 10_249 })
    const s = summarize([a, b], { ...oct, basis: "placed" })
    expect(s.counted.split).toEqual({ items_cents: 18_000, shipping_cents: 2_598, tax_cents: 300, store_credit_cents: 1_000, pm_discount_cents: 0, pm_fee_cents: 900 })
    expect(s.days.find((d) => d.day === "2026-10-10")).toMatchObject({ items_cents: 9_000, tax_cents: 150, pm_fee_cents: 450 })
  })

  it("daily CSV has the split, refund and net columns and a generated_at stamp", () => {
    const csv = dailyCsv([order({ ...split, day: "2026-10-10", total_cents: 10_249 })], { ...oct, basis: "placed" }, "2026-10-17T00:00:00.000Z")
    const [head, ...rows] = csv.replace("﻿", "").trim().split("\r\n")
    expect(head).toBe("date,orders,revenue,gross,items,shipping,tax_included,store_credit,payment_method_discount,payment_method_fee,refunds,excluded_testers,excluded_imported,basis,revenue_definition,generated_at")
    expect(rows.find((r) => r.startsWith("2026-10-10"))).toBe("2026-10-10,1,102.49,102.49,90.00,12.99,1.50,5.00,0.00,4.50,0.00,0,0,placed,\"order total incl. shipping and tax less refunds, by the day the order was placed\",2026-10-17T00:00:00.000Z")
    expect(rows.at(-1)).toMatch(/^total,1,102\.49,102\.49,90\.00,/)
  })

  it("labels refunded orders refunded or partially_refunded, never paid", () => {
    expect(paymentLabel(order())).toBe("paid")
    expect(paymentLabel(order({ paid: false }))).toBe("unpaid")
    expect(paymentLabel(order({ refunded_cents: 100, refund_state: "partial" }))).toBe("partially_refunded")
    expect(paymentLabel(order({ refunded_cents: 10_000, refund_state: "full" }))).toBe("refunded")
  })

  it("orders CSV carries the split, the refund label, an unknown-refund flag and the booking dates", () => {
    const f = order({ ...split, refunded_cents: 10_000, refund_state: "full", refund_unknown: true, legacy: true,
      captured_at: "2026-10-11T01:00:00.000Z", refunded_at: "2026-10-20T01:00:00.000Z", total_cents: 10_000 })
    const csv = ordersCsv([f], { ...oct, basis: "placed" }, "2026-10-17T00:00:00.000Z").replace("﻿", "").trim().split("\r\n")
    const head = csv[0].split(",")
    for (const col of ["payment", "refund_amount_unknown", "captured_at", "refunded_at", "items", "shipping", "tax_included", "store_credit", "payment_method_discount", "payment_method_fee", "refunded", "revenue", "generated_at"]) {
      expect(head).toContain(col)
    }
    const row = csv[1].split(",")
    expect(row[head.indexOf("payment")]).toBe("refunded")
    expect(row[head.indexOf("refund_amount_unknown")]).toBe("yes")
    expect(row[head.indexOf("captured_at")]).toBe("2026-10-11T01:00:00.000Z")
  })

  it("counts imported orders with an unknown refund amount in the summary", () => {
    const known = order({ legacy: true, refunded_cents: 2_000, refund_state: "partial" })
    const unknown = order({ legacy: true, refunded_cents: 10_000, refund_state: "full", refund_unknown: true })
    const s = summarize([known, unknown], { ...oct, basis: "placed", from: "2026-10-30", to: "2026-10-30" })
    expect(s.refunds).toEqual({ orders: 2, cents: 12_000, unknown_orders: 1, unknown_cents: 10_000 })
    expect(s.counted.refunded_cents).toBe(12_000)
  })
})

// Review finding 3: on the cash basis the Orders CSV must tie to the cash Days CSV (same money, same days).
describe("orders CSV on the cash basis ties to the Days CSV", () => {
  const table = (csv: string) => csv.replace(/^﻿/, "").trim().split("\r\n").map((line) => line.split(","))
  const col = (rows: string[][], name: string) => rows[0].indexOf(name)
  const cashNov = { ...nov, basis: "cash" as const }
  const placedOctOrder = order({
    day: "2026-10-20",
    placed_at: "2026-10-20T16:00:00.000Z",
    captures: [ev("2026-10-20T16:00:00.000Z", 10_000, "2026-10-20")],
    captured_at: "2026-10-20T16:00:00.000Z",
    refunds: [ev("2026-11-03T16:00:00.000Z", 4_000, "2026-11-03")],
    refunded_cents: 4_000,
    refunded_at: "2026-11-03T16:00:00.000Z",
    refund_state: "partial",
    items_cents: 9_000,
  })
  const novOrder = order({
    day: "2026-11-10",
    placed_at: "2026-11-10T20:00:00.000Z",
    captures: [ev("2026-11-10T20:00:00.000Z", 5_000, "2026-11-10")],
    captured_at: "2026-11-10T20:00:00.000Z",
    items_cents: 5_000,
  })
  const decemberCapture = order({
    day: "2026-11-20",
    placed_at: "2026-11-20T20:00:00.000Z",
    captures: [ev("2026-12-01T20:00:00.000Z", 7_000, "2026-12-01")],
    captured_at: "2026-12-01T20:00:00.000Z",
  })
  const facts = [crossMonth, placedOctOrder, novOrder, decemberCapture]

  it("each row carries the money that moved in the range, on the day the order is booked", () => {
    const rows = table(ordersCsv(facts, cashNov, "2026-11-30T00:00:00.000Z"))
    const byOrder = new Map(rows.slice(1).map((r) => [r[col(rows, "order")], r]))
    expect(rows.length - 1).toBe(3)
    expect(byOrder.get(crossMonth.number)?.slice(0, 1)).toEqual(["2026-11-02"])
    expect(byOrder.get(crossMonth.number)?.[col(rows, "total")]).toBe("100.00")
    expect(byOrder.get(placedOctOrder.number)).toEqual(expect.any(Array))
    const refundOnly = byOrder.get(placedOctOrder.number) as string[]
    expect(refundOnly[col(rows, "date")]).toBe("2026-10-20")
    expect(refundOnly[col(rows, "total")]).toBe("0.00")
    expect(refundOnly[col(rows, "refunded")]).toBe("40.00")
    expect(refundOnly[col(rows, "revenue")]).toBe("-40.00")
    expect(refundOnly[col(rows, "items")]).toBe("0.00")
  })

  it("the revenue of the Orders CSV sums to the Days CSV total for the same cash range", () => {
    const rows = table(ordersCsv(facts, cashNov, "2026-11-30T00:00:00.000Z"))
    const sum = rows.slice(1).reduce((t, r) => t + Math.round(Number(r[col(rows, "revenue")]) * 100), 0)
    const days = table(dailyCsv(facts, cashNov, "2026-11-30T00:00:00.000Z"))
    const total = days[days.length - 1]
    expect(sum).toBe(summarize(facts, cashNov).counted.revenue_cents)
    expect(sum).toBe(Math.round(Number(total[days[0].indexOf("revenue")]) * 100))
    expect(sum).toBe(10_000)
  })
})


it("counts canceled cash movements in Orders CSV consistently with the summary", () => {
  const f = order({ status: "canceled", refunded_cents: 4000,
    captures: [ev("2026-11-02T18:00:00Z", 10000, "2026-11-02")],
    refunds: [ev("2026-11-03T18:00:00Z", 4000, "2026-11-03")],
  })
  expect(summarize([f], nov).counted.revenue_cents).toBe(6000)
  const row = ordersCsv([f], nov).trim().split("\n")[1].split(",")
  expect(row[4]).toBe("yes")
  expect(row[8]).toBe("60.00")
  const placedRow = ordersCsv([f], { ...oct, basis: "placed" }).trim().split("\n")[1].split(",")
  expect(placedRow[4]).toBe("no")
})
