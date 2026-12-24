import { METHOD_LABELS, type Basis, type Bucket, type CanceledPaid, type DayRow, type MoneyEvent, type OrderFact, type PayMethod, type ReportParams, type Split, type Summary } from "./types"

// Pure sales maths over order facts.
//
// A COUNTED order is paid, not canceled, not a draft, and (by default) not from a
// tester account. It is the same paid test the restock forecast uses (completed
// payment, or the imported record says completed), with canceled orders skipped
// the way the forecast skips them. Revenue = the order totals of counted orders
// minus refunds recorded against them; orders canceled after payment are shown
// separately as cancellations, not as revenue.

export function isCounted(f: OrderFact): boolean {
  return f.paid && f.status !== "canceled" && f.status !== "draft"
}

/** Placement revenue shared by summaries, exports and profit, after all order discounts and refunds. */
export function netRevenue(f: Pick<OrderFact, "total_cents" | "refunded_cents">): number {
  return Math.max(0, f.total_cents - f.refunded_cents)
}

const add = (b: Bucket, cents: number): Bucket => ({ orders: b.orders + 1, cents: b.cents + cents })

/** Half-up integer division for money (non-negative inputs). */
export function divRound(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : Math.floor((numerator * 2 + denominator) / (denominator * 2))
}

/** Every YYYY-MM-DD from `from` to `to`, inclusive (calendar arithmetic, no time zone involved). */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = []
  const end = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10))
  for (let t = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10)); t <= end; t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10))
    if (out.length > 800) break
  }
  return out
}

const ZERO_SPLIT: Split = { items_cents: 0, shipping_cents: 0, tax_cents: 0, store_credit_cents: 0, pm_discount_cents: 0, pm_fee_cents: 0 }

const splitOf = (f: OrderFact): Split => ({
  items_cents: f.items_cents,
  shipping_cents: f.shipping_cents,
  tax_cents: f.tax_cents,
  store_credit_cents: f.store_credit_cents,
  pm_discount_cents: f.pm_discount_cents,
  pm_fee_cents: f.pm_fee_cents,
})

function addSplit(target: Split, from: Split) {
  target.items_cents += from.items_cents
  target.shipping_cents += from.shipping_cents
  target.tax_cents += from.tax_cents
  target.store_credit_cents += from.store_credit_cents
  target.pm_discount_cents += from.pm_discount_cents
  target.pm_fee_cents += from.pm_fee_cents
}

const sumCents = (events: readonly MoneyEvent[]) => events.reduce((t, e) => t + e.cents, 0)

/** The Los Angeles day an order is booked on, cash basis: its first capture. */
export function firstCaptureDay(f: OrderFact): string | null {
  let first: string | null = null
  for (const e of f.captures) if (first === null || e.day < first) first = e.day
  return first
}

/**
 * basis "placed" (default): everything is booked on the day the order was placed.
 * basis "cash": each capture and each refund is booked on its own Los Angeles day (what a bank or
 * Cash App statement shows). The money split follows the order's first capture day; the unpaid and
 * canceled snapshots stay by placement day, since they describe orders, not money movements.
 */
export function summarize(facts: readonly OrderFact[], params: ReportParams): Summary {
  const basis: Basis = params.basis === "cash" ? "cash" : "placed"
  const days = daysBetween(params.from, params.to)
  const perDay = new Map<string, DayRow>(
    days.map((d) => [d, { day: d, orders: 0, revenue_cents: 0, gross_cents: 0, refunded_cents: 0, excluded_testers: 0, excluded_imported: 0, ...ZERO_SPLIT }])
  )
  const perMethod = new Map<PayMethod, { orders: number; revenue_cents: number }>()
  const excluded = { testers: 0, imported: 0 }
  const inRange = (day: string) => day >= params.from && day <= params.to

  let orders = 0
  let gross = 0
  let refunded = 0
  const split: Split = { ...ZERO_SPLIT }
  let promotionDiscount = 0
  let paymentDiscount = 0
  let native: Bucket = { orders: 0, cents: 0 }
  let imported: Bucket = { orders: 0, cents: 0 }
  let unpaid = { orders: 0, cents: 0, cash_app_orders: 0, cash_app_cents: 0 }
  let afterPayment: CanceledPaid = {
    orders: 0, cents: 0,
    refunded: { orders: 0, cents: 0 },
    partly_refunded: { orders: 0, cents: 0, refunded_cents: 0, not_refunded_cents: 0 },
    not_refunded: { orders: 0, cents: 0 },
    not_refunded_cents: 0,
  }
  let beforePayment: Bucket = { orders: 0, cents: 0 }
  let refundOrders = 0
  let refundCents = 0
  let unknownOrders = 0
  let unknownCents = 0
  const customers = { new_orders: 0, repeat_orders: 0, unknown_orders: 0 }

  const bucketFor = (f: OrderFact) => (f.legacy ? "imported" : "native")
  const addNet = (f: OrderFact, cents: number, orderCount: number) => {
    if (bucketFor(f) === "imported") imported = { orders: imported.orders + orderCount, cents: imported.cents + cents }
    else native = { orders: native.orders + orderCount, cents: native.cents + cents }
  }
  const addMethod = (f: OrderFact, cents: number, orderCount: number) => {
    const m = perMethod.get(f.method) ?? { orders: 0, revenue_cents: 0 }
    m.orders += orderCount
    m.revenue_cents += cents
    perMethod.set(f.method, m)
  }
  const addCustomer = (f: OrderFact) => {
    if (f.buyer_key === null) customers.unknown_orders++
    else if (f.first_order) customers.new_orders++
    else customers.repeat_orders++
  }

  for (const f of facts) {
    if (f.status === "draft") continue
    const placedHere = inRange(f.day)
    const touched = placedHere || (basis === "cash" && (f.captures.some((e) => inRange(e.day)) || f.refunds.some((e) => inRange(e.day))))
    if (!touched) continue
    // Count each excluded order once, on its first in-range movement (or placement for a snapshot).
    const firstMovementHere = basis === "cash"
      ? [...f.captures, ...f.refunds].reduce<string | null>((first, e) =>
        inRange(e.day) && (first === null || e.day < first) ? e.day : first, null)
      : null
    const exDay = perDay.get(firstMovementHere ?? f.day)
    if (f.legacy && !params.include_legacy) {
      excluded.imported++
      if (exDay) exDay.excluded_imported++
      continue
    }
    if (f.tester && params.exclude_testers) {
      excluded.testers++
      if (exDay) exDay.excluded_testers++
      continue
    }

    if (placedHere) {
      if (f.status === "canceled") {
        if (f.paid) {
          const back = Math.max(0, Math.min(f.refunded_cents, f.total_cents))
          const outstanding = f.total_cents - back
          afterPayment = { ...afterPayment, ...add(afterPayment, f.total_cents) }
          afterPayment.not_refunded_cents += outstanding
          if (outstanding === 0) afterPayment.refunded = add(afterPayment.refunded, f.total_cents)
          else if (back === 0) afterPayment.not_refunded = add(afterPayment.not_refunded, f.total_cents)
          else {
            afterPayment.partly_refunded = {
              ...add(afterPayment.partly_refunded, f.total_cents),
              refunded_cents: afterPayment.partly_refunded.refunded_cents + back,
              not_refunded_cents: afterPayment.partly_refunded.not_refunded_cents + outstanding,
            }
          }
        } else beforePayment = add(beforePayment, f.total_cents)
      } else if (!f.paid) {
        unpaid = {
          orders: unpaid.orders + 1,
          cents: unpaid.cents + f.total_cents,
          cash_app_orders: unpaid.cash_app_orders + (f.method === "cash_app" ? 1 : 0),
          cash_app_cents: unpaid.cash_app_cents + (f.method === "cash_app" ? f.total_cents : 0),
        }
      }
    }

    if (basis === "placed") {
      if (!placedHere || !isCounted(f)) continue
      const refundedHere = Math.min(f.refunded_cents, f.total_cents)
      const net = netRevenue(f)
      orders++
      gross += f.total_cents
      refunded += refundedHere
      addSplit(split, splitOf(f))
      promotionDiscount += f.promotion_discount_cents
      paymentDiscount += f.payment_discount_cents
      addNet(f, net, 1)
      if (f.refunded_cents > 0) {
        refundOrders++
        refundCents += refundedHere
      }
      // The flag, not the amount: an order whose refund record gives no amount is unknown even when nothing is on file.
      if (f.refund_unknown) {
        unknownOrders++
        unknownCents += refundedHere
      }
      const day = perDay.get(f.day)
      if (day) {
        day.orders++
        day.revenue_cents += net
        day.gross_cents += f.total_cents
        day.refunded_cents += refundedHere
        addSplit(day, splitOf(f))
      }
      addMethod(f, net, 1)
      addCustomer(f)
      continue
    }

    // Cash basis.
    const caps = f.captures.filter((e) => inRange(e.day))
    const refs = f.refunds.filter((e) => inRange(e.day))
    if (caps.length === 0 && refs.length === 0) continue
    const capCents = sumCents(caps)
    const refCents = sumCents(refs)
    gross += capCents
    refunded += refCents
    for (const e of caps) {
      const d = perDay.get(e.day)
      if (d) {
        d.gross_cents += e.cents
        d.revenue_cents += e.cents
      }
    }
    for (const e of refs) {
      const d = perDay.get(e.day)
      if (d) {
        d.refunded_cents += e.cents
        d.revenue_cents -= e.cents
      }
    }
    const bookDay = firstCaptureDay(f)
    const newInRange = bookDay !== null && inRange(bookDay)
    if (newInRange) {
      orders++
      addSplit(split, splitOf(f))
      promotionDiscount += f.promotion_discount_cents
      paymentDiscount += f.payment_discount_cents
      const d = perDay.get(bookDay as string)
      if (d) {
        d.orders++
        addSplit(d, splitOf(f))
      }
      addCustomer(f)
    }
    addNet(f, capCents - refCents, newInRange ? 1 : 0)
    addMethod(f, capCents - refCents, newInRange ? 1 : 0)
    if (refs.length > 0) {
      refundOrders++
      refundCents += refCents
    }
    // A flagged order is counted by the flag, as on the placed basis, whenever its money moved in the range: its refund
    // amount is unknown, so no dated refund may show it (an unknown refund with no refund in the range is still a gap).
    // It counts once per ORDER: in the range of its first dated refund (the record's own), else in the range of its
    // capture. A later known staff refund in another range is booked in the money but is not a second alert.
    const firstRefundDay = f.refunds.length ? f.refunds.reduce((a, b) => (b.at < a.at ? b : a)).day : null
    if (f.refund_unknown && (firstRefundDay !== null ? inRange(firstRefundDay) : caps.length > 0)) {
      unknownOrders++
      unknownCents += refCents
    }
  }

  const revenue = gross - refunded
  return {
    range: { from: params.from, to: params.to, days: days.length },
    options: { include_legacy: params.include_legacy, exclude_testers: params.exclude_testers, basis },
    counted: { orders, gross_cents: gross, refunded_cents: refunded, revenue_cents: revenue, aov_cents: divRound(Math.max(0, revenue), orders), split, promotion_discount_cents: promotionDiscount, payment_discount_cents: paymentDiscount, discount_cents: promotionDiscount + paymentDiscount },
    by_origin: { native, imported },
    unpaid,
    canceled: { after_payment: afterPayment, before_payment: beforePayment },
    refunds: { orders: refundOrders, cents: refundCents, unknown_orders: unknownOrders, unknown_cents: unknownCents },
    methods: [...perMethod.entries()]
      .map(([method, v]) => ({
        method,
        label: METHOD_LABELS[method],
        orders: v.orders,
        revenue_cents: v.revenue_cents,
        share: revenue > 0 ? v.revenue_cents / revenue : 0,
      }))
      .filter((m) => m.orders > 0 || m.revenue_cents !== 0)
      .sort((a, b) => b.revenue_cents - a.revenue_cents),
    customers,
    days: [...perDay.values()],
    excluded,
  }
}

/** The facts of counted orders in the range (what the top-products query is restricted to). */
export function countedInRange(facts: readonly OrderFact[], params: ReportParams): OrderFact[] {
  const cash = params.basis === "cash"
  return facts.filter((f) => {
    if (!(params.include_legacy || !f.legacy) || (params.exclude_testers && f.tester) || f.status === "draft") return false
    if (cash) return f.captures.some((e) => e.day >= params.from && e.day <= params.to)
    return isCounted(f) && f.day >= params.from && f.day <= params.to
  })
}

/** Marks each buyer's first counted order (by placement time) across ALL facts. */
export function markFirstOrders(facts: OrderFact[]): OrderFact[] {
  const seen = new Set<string>()
  const sorted = [...facts].sort((a, b) => a.placed_at.localeCompare(b.placed_at) || a.id.localeCompare(b.id))
  const first = new Set<string>()
  for (const f of sorted) {
    if (!isCounted(f) || f.buyer_key === null) continue
    if (!seen.has(f.buyer_key)) {
      seen.add(f.buyer_key)
      first.add(f.id)
    }
  }
  return facts.map((f) => ({ ...f, first_order: first.has(f.id) }))
}

/** One order's revenue in a range, exactly as summarize() books it; `booked` = it counts as an order of the range. */
export type RevenueMovement = { fact: OrderFact; revenue_cents: number; booked: boolean }

/**
 * Per-order revenue of the range under summarize()'s rules, so any split of it (e.g. by shipping method) sums to the
 * Sales report's revenue and order count. Placed basis: counted orders placed in the range, net of their refunds.
 * Cash basis: the captures minus the refunds dated in the range (a refund-only order has negative revenue and is not
 * booked); an order is booked in the range of its first capture.
 */
export function revenueMovements(facts: readonly OrderFact[], params: ReportParams): RevenueMovement[] {
  const inRange = (day: string) => day >= params.from && day <= params.to
  const out: RevenueMovement[] = []
  for (const f of facts) {
    if (f.status === "draft" || (f.legacy && !params.include_legacy) || (f.tester && params.exclude_testers)) continue
    if (params.basis !== "cash") {
      if (inRange(f.day) && isCounted(f)) out.push({ fact: f, revenue_cents: netRevenue(f), booked: true })
      continue
    }
    const caps = f.captures.filter((e) => inRange(e.day))
    const refs = f.refunds.filter((e) => inRange(e.day))
    if (caps.length === 0 && refs.length === 0) continue
    const first = firstCaptureDay(f)
    out.push({ fact: f, revenue_cents: sumCents(caps) - sumCents(refs), booked: first !== null && inRange(first) })
  }
  return out
}
