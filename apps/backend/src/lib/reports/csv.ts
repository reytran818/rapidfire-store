import { RawCell, toCsv } from "../lab-data/csv"
import { firstCaptureDay, isCounted, netRevenue, summarize } from "./summarize"
import { METHOD_LABELS, type MoneyEvent, type OrderFact, type ReportParams } from "./types"

// CSV exports of the sales report. No names, emails or addresses: staff open
// the order for those. Every cell passes through toCsv's formula guard.
// Every row ends with the time the figures were generated (they can lag a minute per process).

export const money = (cents: number) => (cents / 100).toFixed(2)

/** A money cell. A negative amount is written as a plain number (-40.00), so spreadsheets can sum it. */
export const amountCell = (cents: number) => (cents < 0 ? new RawCell(money(cents)) : money(cents))

/** Order payment state for staff: a refunded order is never labelled paid. */
export function paymentLabel(f: OrderFact): "unpaid" | "paid" | "partially_refunded" | "refunded" {
  if (!f.paid) return "unpaid"
  if (f.refund_state === "full") return "refunded"
  if (f.refund_state === "partial") return "partially_refunded"
  return "paid"
}

export function dailyCsv(facts: readonly OrderFact[], params: ReportParams, generatedAt: string = new Date().toISOString()): string {
  const s = summarize(facts, params)
  const basis = s.options.basis
  const definition =
    basis === "cash"
      ? "captures and refunds on the day they happened, incl. shipping and tax; excludes store credit"
      : "order total incl. shipping and tax less refunds, by the day the order was placed"
  const row = (
    label: string,
    orders: number,
    gross: number,
    sp: typeof s.counted.split,
    refunded: number,
    net: number,
    ex: { testers: number; imported: number }
  ) => [
    label,
    orders,
    amountCell(net),
    amountCell(gross),
    amountCell(sp.items_cents),
    amountCell(sp.shipping_cents),
    amountCell(sp.tax_cents),
    amountCell(sp.store_credit_cents),
    amountCell(sp.pm_discount_cents),
    amountCell(sp.pm_fee_cents),
    amountCell(refunded),
    ex.testers,
    ex.imported,
    basis,
    definition,
    generatedAt,
  ]
  return toCsv([
    [
      "date",
      "orders",
      "revenue",
      "gross",
      "items",
      "shipping",
      "tax_included",
      "store_credit",
      "payment_method_discount",
      "payment_method_fee",
      "refunds",
      "excluded_testers",
      "excluded_imported",
      "basis",
      "revenue_definition",
      "generated_at",
    ],
    ...s.days.map((d) => row(d.day, d.orders, d.gross_cents, d, d.refunded_cents, d.revenue_cents, { testers: d.excluded_testers, imported: d.excluded_imported })),
    row("total", s.counted.orders, s.counted.gross_cents, s.counted.split, s.counted.refunded_cents, s.counted.revenue_cents, s.excluded),
  ])
}

export function methodsCsv(facts: readonly OrderFact[], params: ReportParams, generatedAt: string = new Date().toISOString()): string {
  const s = summarize(facts, params)
  return toCsv([
    ["payment_method", "orders", "revenue", "share_of_revenue", "basis", "generated_at"],
    ...s.methods.map((m) => [m.label, m.orders, amountCell(m.revenue_cents), `${(m.share * 100).toFixed(1)}%`, s.options.basis, generatedAt]),
  ])
}

/**
 * One row per order. Placed basis: the whole order (placed that day). Cash basis: the money that moved in the range
 * (captures and refunds on their own LA days), dated by the order's booking day (its first capture), with the money
 * split only when that day is in range; the same rules as the cash Days CSV, so the columns sum to it.
 */
export function ordersCsv(facts: readonly OrderFact[], params: ReportParams, generatedAt: string = new Date().toISOString()): string {
  const cash = params.basis === "cash"
  const inRange = (day: string) => day >= params.from && day <= params.to
  const inRangeCents = (events: readonly MoneyEvent[]) => events.reduce((t, e) => (inRange(e.day) ? t + e.cents : t), 0)
  const rows = facts
    .filter(
      (f) =>
        (cash ? f.captures.some((e) => inRange(e.day)) || f.refunds.some((e) => inRange(e.day)) : inRange(f.day)) &&
        (params.include_legacy || !f.legacy) &&
        !(params.exclude_testers && f.tester) &&
        f.status !== "draft"
    )
    .sort((a, b) => a.placed_at.localeCompare(b.placed_at))
    .map((f) => {
      const booked = cash ? (firstCaptureDay(f) ?? f.day) : f.day
      const inBooking = inRange(booked)
      const captured = cash ? inRangeCents(f.captures) : f.total_cents
      const refunded = cash ? inRangeCents(f.refunds) : f.refunded_cents
      const revenue = cash ? captured - refunded : isCounted(f) ? netRevenue(f) : 0
      const split = !cash || inBooking ? f : null
      return [
        booked,
        f.number,
        f.status,
        paymentLabel(f),
        cash || isCounted(f) ? "yes" : "no",
        METHOD_LABELS[f.method],
        amountCell(captured),
        amountCell(refunded),
        amountCell(revenue),
        f.legacy ? "imported" : "store",
        f.buyer_key === null ? "unknown" : f.first_order ? "new" : "repeat",
        amountCell(split?.items_cents ?? 0),
        amountCell(split?.shipping_cents ?? 0),
        amountCell(split?.tax_cents ?? 0),
        amountCell(split?.store_credit_cents ?? 0),
        amountCell(split?.pm_discount_cents ?? 0),
        amountCell(split?.pm_fee_cents ?? 0),
        f.refund_unknown ? "yes" : "no",
        f.captured_at ?? "",
        f.refunded_at ?? "",
        cash ? "cash" : "placed",
        generatedAt,
      ]
    })
  return toCsv([
    [
      "date",
      "order",
      "status",
      "payment",
      "counted_as_revenue",
      "payment_method",
      "total",
      "refunded",
      "revenue",
      "origin",
      "customer",
      "items",
      "shipping",
      "tax_included",
      "store_credit",
      "payment_method_discount",
      "payment_method_fee",
      "refund_amount_unknown",
      "captured_at",
      "refunded_at",
      "basis",
      "generated_at",
    ],
    ...rows,
  ])
}
