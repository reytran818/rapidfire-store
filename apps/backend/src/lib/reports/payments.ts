import { dayKey } from "../forecasting/engine"
import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { toCsv } from "../lab-data/csv"
import { shiftDay } from "./range"
import { METHOD_LABELS, type OrderFact, type ReportParams } from "./types"
import { methodOf } from "./facts"
import { amountCell } from "./csv"
import { isCounted } from "./summarize"

// Payment-level export for reconciling against processor, Cash App and bank statements: one row per
// captured payment and one row per refund. No names, emails or addresses. The only staff identity is the
// admin user id that marked a Cash App payment paid (from the Cash App ledger).
// Crypto chain and hash are shown only for a payment the verification job accepted (verified or completed).

const toCents = (dollars: unknown) => Math.round(Number(dollars ?? 0) * 100)

export const PAYMENT_ROW_LIMIT = 20_000

export const PAYMENTS_SQL = `
select o.id as order_id, o.display_id, o.custom_display_id,
       p.id as payment_id, p.provider_id, p.captured_at,
       (select coalesce(json_agg(json_build_object('id', c.id, 'at', c.created_at, 'amount', c.amount) order by c.created_at), '[]'::json)
          from capture c where c.payment_id = p.id and c.deleted_at is null) as captures,
       (select coalesce(json_agg(json_build_object('id', r.id, 'at', r.created_at, 'amount', r.amount) order by r.created_at), '[]'::json)
          from refund r where r.payment_id = p.id and r.deleted_at is null) as refunds,
       ca.cashapp_txn_id, ca.captured_by as marked_paid_by, ca.captured_at as marked_paid_at,
       cs.chain as crypto_chain, cs.tx_hash as crypto_tx_hash
  from payment p
  join order_payment_collection opc on opc.payment_collection_id = p.payment_collection_id and opc.deleted_at is null
  join "order" o on o.id = opc.order_id and o.deleted_at is null and o.is_draft_order = false
  left join lateral (select x.cashapp_txn_id, x.captured_by, x.captured_at from cashapp_payment x
                      where x.payment_id = p.id and x.deleted_at is null order by x.created_at desc limit 1) ca on true
  left join lateral (select y.chain, y.tx_hash from crypto_session_state y
                      where y.payment_session_id = p.payment_session_id and y.status in ('verified', 'completed')
                        and y.deleted_at is null order by y.created_at desc limit 1) cs on true
 where p.deleted_at is null
   and ((o.created_at >= ?::timestamptz and o.created_at < ?::timestamptz)
        or exists (select 1 from capture c where c.payment_id = p.id and c.deleted_at is null
                     and c.created_at >= ?::timestamptz and c.created_at < ?::timestamptz)
        or exists (select 1 from refund r where r.payment_id = p.id and r.deleted_at is null
                     and r.created_at >= ?::timestamptz and r.created_at < ?::timestamptz)
        or (o.metadata -> 'legacy_payment' ->> 'paid_at_iso') between ? and ?
        or (o.metadata -> 'legacy_payment' ->> 'refunded_at_iso') between ? and ?)
 order by o.created_at, p.created_at
 limit ${PAYMENT_ROW_LIMIT + 1}`

export type PaymentRow = {
  booking_day: string
  row_type: "payment" | "refund"
  order: string
  payment_id: string
  refund_id: string
  provider: string
  method: string
  origin: "store" | "imported"
  captured_at: string
  amount_cents: number
  refund_cents: number
  refunded_at: string
  refund_unknown: boolean
  cashapp_txn_id: string
  marked_paid_by: string
  marked_paid_at: string
  crypto_chain: string
  crypto_tx_hash: string
  /** "yes", or "no: <reason>" when the Days CSV of the same basis does not book this money (rows are never dropped). */
  counted: string
}

type SqlRow = Record<string, any>
type Ev = { id: string; at: string; day: string; cents: number }

function events(value: unknown): Ev[] {
  let list: unknown = value
  if (typeof value === "string") {
    try {
      list = JSON.parse(value)
    } catch {
      list = []
    }
  }
  if (!Array.isArray(list)) return []
  const out: Ev[] = []
  for (const e of list) {
    const t = Date.parse(String(e?.at ?? ""))
    if (Number.isNaN(t)) continue
    out.push({ id: String(e?.id ?? ""), at: new Date(t).toISOString(), day: dayKey(t), cents: toCents(e?.amount) })
  }
  return out.sort((a, b) => a.at.localeCompare(b.at))
}

const iso = (value: unknown): string => {
  if (!value) return ""
  const t = Date.parse(String(value))
  return Number.isNaN(t) ? "" : new Date(t).toISOString()
}

export class PaymentRangeTooLargeError extends Error {
  constructor() {
    super(`More than ${PAYMENT_ROW_LIMIT} payments in this range. Choose a shorter range.`)
  }
}

/** The UTC window that surely covers every Los Angeles day in the range (the exact day is checked in code). */
export function paymentWindow(params: Pick<ReportParams, "from" | "to">): { lo: string; hi: string } {
  return { lo: `${shiftDay(params.from, -1)}T00:00:00Z`, hi: `${shiftDay(params.to, 2)}T00:00:00Z` }
}

export async function loadPaymentRows(db: KnexLike, params: Pick<ReportParams, "from" | "to">): Promise<SqlRow[]> {
  const { lo, hi } = paymentWindow(params)
  const day = [lo.slice(0, 10), `${hi.slice(0, 10)}~`]
  const rows = rowsOf(await db.raw(PAYMENTS_SQL, [lo, hi, lo, hi, lo, hi, ...day, ...day]))
  if (rows.length > PAYMENT_ROW_LIMIT) throw new PaymentRangeTooLargeError()
  return rows
}

/**
 * The payments CSV for a range. The payment rows are read first and the order facts after them, uncached, so
 * every order in the rows is in the facts (a row without facts stops the export). The file is stamped with the
 * time of that read, not with the age of any cache.
 */
export async function loadPaymentsCsv(
  params: ReportParams,
  deps: { loadRows: () => Promise<SqlRow[]>; loadFacts: () => Promise<OrderFact[]>; now?: () => Date }
): Promise<string> {
  const sql = await deps.loadRows()
  const facts = await deps.loadFacts()
  const generatedAt = (deps.now ?? (() => new Date()))().toISOString()
  return paymentsCsv(buildPaymentRows(sql, facts, params), params, generatedAt)
}

/**
 * Placed basis only: the ids of refunds that take an order past its total, read in time order across all of the
 * order's payments (the placed Days CSV caps refunds at the total). Imported orders carry their refunds on the record.
 */
function overTotalRefunds(sql: readonly SqlRow[], byId: ReadonlyMap<string, OrderFact>, cash: boolean): Map<string, number> {
  // refund id -> the cents of it the Days CSV books (0 = wholly above the total; between 0 and the amount = straddles it)
  const over = new Map<string, number>()
  if (cash) return over
  const perOrder = new Map<string, Ev[]>()
  for (const r of sql) {
    const fact = byId.get(r.order_id)
    if (!fact || fact.legacy) continue
    perOrder.set(r.order_id, [...(perOrder.get(r.order_id) ?? []), ...events(r.refunds)])
  }
  for (const [orderId, list] of perOrder) {
    const total = byId.get(orderId)?.total_cents ?? 0
    let running = 0
    const ordered = [...list].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
    for (const e of ordered) {
      const before = running
      running += e.cents
      if (running > total) over.set(e.id, Math.max(0, Math.min(e.cents, total - before)))
    }
  }
  return over
}

/**
 * The Days CSV of the same basis is the reference. Cash basis: every capture and refund in the range is booked there,
 * so every row is counted. Placed basis: a canceled or unpaid order is not revenue, and a refund past the total is not counted.
 */
function countedOf(fact: OrderFact, kind: "payment" | "refund", refundId: string, cash: boolean, overTotal: ReadonlyMap<string, number>, refundCents = 0): string {
  if (cash) return "yes"
  if (!isCounted(fact)) return fact.status === "canceled" ? "no: order canceled" : "no: order not paid"
  if (kind === "refund" && refundId !== "" && overTotal.has(refundId)) {
    const part = overTotal.get(refundId) ?? 0
    // A refund that straddles the total is booked up to the total, so say how much of it is counted.
    return part > 0 && part < refundCents
      ? `part: refund above order total (${(part / 100).toFixed(2)} of ${(refundCents / 100).toFixed(2)} counted)`
      : "no: refund above order total"
  }
  return "yes"
}

/** Pure: turns payment rows and the order facts into export rows for the range and basis. */
export function buildPaymentRows(sql: readonly SqlRow[], facts: readonly OrderFact[], params: ReportParams): PaymentRow[] {
  const byId = new Map(facts.map((f) => [f.id, f]))
  const cash = params.basis === "cash"
  const inRange = (day: string) => day >= params.from && day <= params.to
  const out: PaymentRow[] = []
  const legacyRefundDone = new Set<string>()
  const legacyPaidDone = new Set<string>()
  const refundOverTotal = overTotalRefunds(sql, byId, cash)

  for (const r of sql) {
    const fact = byId.get(r.order_id)
    // A payment row must never vanish from the export: the facts are read after the rows, so this only happens
    // when the order changed while the export ran. Stop, and let the person run it again.
    if (!fact) throw new Error("Payment row has no order facts: an order changed while the export ran. Run the export again.")
    if (fact.status === "draft") continue
    if (fact.legacy && !params.include_legacy) continue
    if (fact.tester && params.exclude_testers) continue
    const method = METHOD_LABELS[methodOf(r.provider_id ?? null, null, false)]
    const base = {
      order: fact.number,
      payment_id: String(r.payment_id),
      provider: String(r.provider_id ?? ""),
      method: fact.legacy && fact.method !== "other" ? METHOD_LABELS[fact.method] : method,
      origin: fact.legacy ? ("imported" as const) : ("store" as const),
      cashapp_txn_id: String(r.cashapp_txn_id ?? ""),
      marked_paid_by: String(r.marked_paid_by ?? ""),
      marked_paid_at: iso(r.marked_paid_at),
      crypto_chain: String(r.crypto_chain ?? ""),
      crypto_tx_hash: String(r.crypto_tx_hash ?? ""),
    }
    const caps = events(r.captures)
    const refs = events(r.refunds)

    // One payment row per capture, each on its own day, as the cash-basis summary books them. An imported order
    // was paid once, when the old app says so (its record, not the replayed capture row), so it is emitted once.
    const captures = fact.legacy ? (legacyPaidDone.has(fact.id) ? [] : fact.captures) : caps
    if (fact.legacy) legacyPaidDone.add(fact.id)
    for (const c of captures) {
      const booking = cash ? c.day : fact.day
      if (!inRange(booking)) continue
      out.push({
        ...base,
        booking_day: booking,
        row_type: "payment",
        refund_id: "",
        captured_at: c.at,
        amount_cents: c.cents,
        refund_cents: 0,
        refunded_at: "",
        refund_unknown: false,
        counted: countedOf(fact, "payment", "", cash, refundOverTotal),
      })
    }
    if (fact.legacy) {
      // Imported refunds live in the order record, not in refund rows: attach them to the order's first payment row.
      if (!legacyRefundDone.has(fact.id)) {
        legacyRefundDone.add(fact.id)
        for (const e of fact.refunds) {
          const booking = cash ? e.day : fact.day
          if (!inRange(booking)) continue
          out.push({
            ...base,
            booking_day: booking,
            row_type: "refund",
            refund_id: "",
            captured_at: "",
            amount_cents: 0,
            refund_cents: e.cents,
            refunded_at: e.at,
            refund_unknown: fact.refund_unknown,
            counted: countedOf(fact, "refund", "", cash, refundOverTotal),
          })
        }
      }
      continue
    }
    for (const e of refs) {
      const booking = cash ? e.day : fact.day
      if (!inRange(booking)) continue
      out.push({
        ...base,
        booking_day: booking,
        row_type: "refund",
        refund_id: e.id,
        captured_at: "",
        amount_cents: 0,
        refund_cents: e.cents,
        refunded_at: e.at,
        refund_unknown: false,
        counted: countedOf(fact, "refund", e.id, cash, refundOverTotal, e.cents),
      })
    }
  }
  return out.sort((a, b) => a.booking_day.localeCompare(b.booking_day) || a.order.localeCompare(b.order) || a.row_type.localeCompare(b.row_type))
}


export function paymentsCsv(rows: readonly PaymentRow[], params: ReportParams, generatedAt: string = new Date().toISOString()): string {
  const basis = params.basis === "cash" ? "cash" : "placed"
  return toCsv([
    [
      "date",
      "row_type",
      "order",
      "payment_id",
      "refund_id",
      "provider",
      "payment_method",
      "origin",
      "captured_at",
      "amount",
      "refund_amount",
      "refunded_at",
      "refund_amount_unknown",
      "cashapp_txn_id",
      "marked_paid_by",
      "marked_paid_at",
      "crypto_chain",
      "crypto_tx_hash",
      "counted",
      "basis",
      "generated_at",
    ],
    ...rows.map((r) => [
      r.booking_day,
      r.row_type,
      r.order,
      r.payment_id,
      r.refund_id,
      r.provider,
      r.method,
      r.origin,
      r.captured_at,
      r.row_type === "payment" ? amountCell(r.amount_cents) : "",
      r.row_type === "refund" ? amountCell(r.refund_cents) : "",
      r.refunded_at,
      r.refund_unknown ? "yes" : "no",
      r.cashapp_txn_id,
      r.marked_paid_by,
      r.marked_paid_at,
      r.crypto_chain,
      r.crypto_tx_hash,
      r.counted,
      basis,
      generatedAt,
    ]),
  ])
}
