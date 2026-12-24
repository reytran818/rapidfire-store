import { dayKey } from "../forecasting/engine"
import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { dbOf, pgArray } from "../inventory/settle"
import { loadTesterFilter } from "../staff/notes"
import { markFirstOrders } from "./summarize"
import type { MoneyEvent, OrderFact, PayMethod, RefundState } from "./types"

// Loads one fact per order with a handful of set-based queries (no per-order
// lookups) and caches them briefly per process.

export const FACTS_TTL_MS = 60_000

const toCents = (dollars: unknown) => Math.round(Number(dollars ?? 0) * 100)

export function methodOf(providerId: string | null, legacyMethod: string | null, legacy: boolean): PayMethod {
  const legacyKey = (legacyMethod ?? "").toLowerCase()
  if (legacy) {
    if (legacyKey === "cash_app" || legacyKey === "cashapp") return "cash_app"
    if (legacyKey.startsWith("crypto")) return "crypto"
    if (legacyKey === "cards" || legacyKey === "card") return "card"
    return "other"
  }
  const provider = providerId ?? ""
  if (provider.includes("cashapp")) return "cash_app"
  if (provider.includes("crypto")) return "crypto"
  if (provider.includes("octopay") || provider.includes("stripe") || provider.includes("card")) return "card"
  return "other"
}

// Tax inside a line: tax-inclusive prices hold it (amount minus amount / (1 + rate)); exclusive prices add it
// (amount x rate). Rates are percentages; several tax lines on one item add up.
const TAX_OF = (inclusive: string, base: string, rate: string) =>
  `case when ${inclusive} then ${base} - ${base} / (1 + ${rate} / 100.0) else ${base} * ${rate} / 100.0 end`

export const FACTS_SQL = `
select o.id, o.display_id, o.custom_display_id, o.created_at, o.status, o.customer_id, lower(o.email) as email,
       (o.custom_display_id is not null and o.custom_display_id = o.metadata ->> 'legacy_order_number'
         and jsonb_exists(o.metadata, 'legacy_order_id')) as legacy,
       o.metadata -> 'legacy_payment' ->> 'status' as legacy_status,
       o.metadata -> 'legacy_payment' ->> 'method' as legacy_method,
       o.metadata -> 'legacy_payment' ->> 'refunded_at_iso' as legacy_refunded_at,
       -- original_order_total: current_order_total already has returned items taken off, and the refund
       -- of a return is also in refunded below, so using it would subtract a return twice.
       coalesce((s.totals ->> 'original_order_total')::numeric, (s.totals ->> 'current_order_total')::numeric) as total,
       exists (select 1 from order_payment_collection opc
                 join payment_collection pc on pc.id = opc.payment_collection_id and pc.deleted_at is null
                where opc.order_id = o.id and opc.deleted_at is null and pc.status = 'completed') as collection_paid,
       (select p.provider_id from order_payment_collection opc
          join payment p on p.payment_collection_id = opc.payment_collection_id and p.deleted_at is null
         where opc.order_id = o.id and opc.deleted_at is null
         order by (p.canceled_at is not null), p.created_at desc limit 1) as provider_id,
       (select coalesce(sum(r.amount), 0) from order_payment_collection opc
          join payment p on p.payment_collection_id = opc.payment_collection_id and p.deleted_at is null
          join refund r on r.payment_id = p.id and r.deleted_at is null
         where opc.order_id = o.id and opc.deleted_at is null) as refunded,
       o.metadata -> 'legacy_payment' ->> 'refundAmountCents' as legacy_refund_cents,
       o.metadata -> 'legacy_payment' ->> 'paid_at_iso' as legacy_paid_at,
       -- Each capture and refund with its own time, so cash-basis reports book it on its own day.
       (select coalesce(json_agg(json_build_object('at', c.created_at, 'amount', c.amount) order by c.created_at), '[]'::json)
          from order_payment_collection opc
          join payment p on p.payment_collection_id = opc.payment_collection_id and p.deleted_at is null
          join capture c on c.payment_id = p.id and c.deleted_at is null
         where opc.order_id = o.id and opc.deleted_at is null) as captures,
       (select coalesce(json_agg(json_build_object('at', r.created_at, 'amount', r.amount, 'by', r.created_by) order by r.created_at), '[]'::json)
          from order_payment_collection opc
          join payment p on p.payment_collection_id = opc.payment_collection_id and p.deleted_at is null
          join refund r on r.payment_id = p.id and r.deleted_at is null
         where opc.order_id = o.id and opc.deleted_at is null) as refunds,
       il.items, sh.shipping, il.tax_items + sh.tax_shipping as tax,
       cl.store_credit, cl.pm_discount, cl.pm_fee,
       exists (select 1 from loyalty_account la
                where la.customer_id = o.customer_id and la.deleted_at is null
                  and la.metadata -> 'legacy_internal' ->> 'is_tester' = 'true') as tester,
       -- Deal costs. Promotion adjustments are per line item and versioned with the order: take each current line's
       -- adjustments at that relation's exact version, including an empty replacement. The crypto discount is a positive credit line.
       coalesce((select sum(ola.amount) from order_item oi
                   join order_line_item_adjustment ola on ola.item_id = oi.item_id and ola.deleted_at is null
                  where oi.order_id = o.id and oi.version = o.version and oi.deleted_at is null
                    and ola.version = oi.version), 0) as promotion_discount,
       coalesce((select sum(cl.amount) from order_credit_line cl
                  where cl.order_id = o.id and cl.deleted_at is null and cl.reference = 'payment_method_discount'
                    and cl.version = o.version), 0) as payment_discount
  from "order" o
  left join lateral (
    select coalesce(sum(l.base), 0) as items,
           coalesce(sum(${TAX_OF("l.inclusive", "l.base", "l.rate")}), 0) as tax_items
      from (select oi.quantity * coalesce(oi.unit_price, li.unit_price)
                     - coalesce((select sum(a.amount) from order_line_item_adjustment a where a.item_id = li.id and a.version = oi.version and a.deleted_at is null), 0) as base,
                   coalesce(li.is_tax_inclusive, false) as inclusive,
                   coalesce((select sum(t.rate) from order_line_item_tax_line t where t.item_id = li.id and t.deleted_at is null), 0) as rate
              from order_item oi
              join order_line_item li on li.id = oi.item_id and li.deleted_at is null
             where oi.order_id = o.id and oi.version = o.version and oi.deleted_at is null) l
  ) il on true
  left join lateral (
    select coalesce(sum(m.base), 0) as shipping,
           coalesce(sum(${TAX_OF("m.inclusive", "m.base", "m.rate")}), 0) as tax_shipping
      from (select sm.amount
                     - coalesce((select sum(a.amount) from order_shipping_method_adjustment a where a.shipping_method_id = sm.id and a.version = os.version and a.deleted_at is null), 0) as base,
                   coalesce(sm.is_tax_inclusive, false) as inclusive,
                   coalesce((select sum(t.rate) from order_shipping_method_tax_line t where t.shipping_method_id = sm.id and t.deleted_at is null), 0) as rate
              from order_shipping os
              join order_shipping_method sm on sm.id = os.shipping_method_id and sm.deleted_at is null
             where os.order_id = o.id and os.version = o.version and os.deleted_at is null
               and os.return_id is null and os.claim_id is null and os.exchange_id is null) m
  ) sh on true
  left join lateral (
    select coalesce(sum(c.amount) filter (where c.reference = 'store-credit'), 0) as store_credit,
           coalesce(sum(c.amount) filter (where c.reference = 'payment_method_discount'), 0) as pm_discount,
           coalesce(sum(c.amount) filter (where c.reference = 'payment_method_fee'), 0) as pm_fee
      from order_credit_line c
     where c.order_id = o.id and c.version = o.version and c.deleted_at is null
  ) cl on true
  left join lateral (select totals from order_summary where order_id = o.id and version = o.version and deleted_at is null) s on true
 where o.deleted_at is null and o.is_draft_order = false`

const asEvents = (value: unknown): Array<{ at: string; cents: number; by: string | null }> => {
  const list = typeof value === "string" ? safeJson(value) : value
  if (!Array.isArray(list)) return []
  const out: Array<{ at: string; cents: number; by: string | null }> = []
  for (const e of list) {
    const t = Date.parse(String(e?.at ?? ""))
    if (Number.isNaN(t)) continue
    out.push({ at: new Date(t).toISOString(), cents: toCents(e?.amount ?? 0), by: typeof e?.by === "string" ? e.by : null })
  }
  return out
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** The JSON carries decimal dollars from the database (key amount): converted to cents once, here. */
const toEvents = (value: unknown): MoneyEvent[] =>
  asEvents(value)
    .map((e) => ({ at: e.at, day: dayKey(Date.parse(e.at)), cents: e.cents }))
    .sort((a, b) => a.at.localeCompare(b.at))

/** The importer's own refund rows (created_by "convex-import") carry the time the import ran, not a refund time. */
export const IMPORT_REFUND_ACTOR = "convex-import"
const splitRefundRows = (value: unknown) => {
  const rows = asEvents(value)
  const asEvent = (e: { at: string; cents: number }): MoneyEvent => ({ at: e.at, day: dayKey(Date.parse(e.at)), cents: e.cents })
  const byAt = (a: MoneyEvent, b: MoneyEvent) => a.at.localeCompare(b.at)
  return {
    importer: rows.filter((e) => e.by === IMPORT_REFUND_ACTOR).map(asEvent).sort(byAt),
    staff: rows.filter((e) => e.by !== IMPORT_REFUND_ACTOR).map(asEvent).sort(byAt),
  }
}

const isoOrNull = (value: unknown): string | null => {
  if (typeof value !== "string" || value === "") return null
  const t = Date.parse(value)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

export function refundStateOf(totalCents: number, refundedCents: number): RefundState {
  if (refundedCents <= 0) return "none"
  return totalCents > 0 && refundedCents >= totalCents ? "full" : "partial"
}

export async function loadOrderFacts(db: KnexLike): Promise<OrderFact[]> {
  const rows = rowsOf(await db.raw(FACTS_SQL))
  const facts: OrderFact[] = rows.map((r) => {
    const legacy = r.legacy === true
    const total = toCents(r.total)
    const placedAt = new Date(r.created_at).toISOString()
    const paid = r.collection_paid === true || (legacy && r.legacy_status === "completed")
    const buyer = r.customer_id ? `c:${r.customer_id}` : r.email ? `e:${r.email}` : null

    // Refunds. Imported orders keep the old app's record: an amount when it has one, else the order is
    // flagged "refund amount unknown" (and, as before, counted as the whole total when it has a refund time).
    // Zero is no amount: the importer refunds the whole total for a refunded order with no positive amount.
    const legacyRefundedAt = legacy ? isoOrNull(r.legacy_refunded_at) : null
    const legacyAmount = legacy && r.legacy_refund_cents != null && r.legacy_refund_cents !== "" ? Number(r.legacy_refund_cents) : NaN
    const legacyAmountKnown = Number.isFinite(legacyAmount) && legacyAmount > 0
    const legacyStatus = String(r.legacy_status ?? "")
    const legacyRefundFlag = legacy && (!!r.legacy_refunded_at || legacyStatus === "refunded" || legacyStatus === "partially_refunded")
    const refundUnknown = legacyRefundFlag && !legacyAmountKnown
    // The refund rows Medusa holds: the importer's row for an imported refund, and any refund made on the order
    // afterwards by staff (the importer writes no row for a flag-less record, so nothing is counted twice).
    const rowsRefunded = Math.min(toCents(r.refunded), total)
    let refundedCents: number
    const rowEvents = toEvents(r.refunds)
    const { importer: importRows, staff: staffRows } = splitRefundRows(r.refunds)
    let refunds: MoneyEvent[]
    if (legacy && legacyRefundFlag) {
      // The record's amount, else the whole total when it has a refund time, else the importer's rows.
      const fromRecord = legacyAmountKnown ? Math.min(Math.round(legacyAmount), total) : r.legacy_refunded_at ? total : 0
      const staffCents = staffRows.reduce((sum, e) => sum + e.cents, 0)
      // Staff refunds add to the record even when its duplicate replay row is missing.
      refundedCents = Math.min(total, Math.max(fromRecord + staffCents, rowsRefunded))
      // The importer's row only carries the import time. With no refund time on the old record, the refund is booked
      // on the day the order was paid (the old app gives no better date), else its placement day.
      const recordAt = legacyRefundedAt ?? isoOrNull(r.legacy_paid_at) ?? placedAt
      const recordEvent = (cents: number): MoneyEvent[] =>
        recordAt && cents > 0 ? [{ at: recordAt, day: dayKey(Date.parse(recordAt)), cents }] : []
      if (fromRecord > 0) {
        // Keep each staff refund on its own date. The importer row duplicates the record;
        // reduce only the record share if needed to leave room for later staff refunds.
        const recordCents = Math.max(0, Math.min(fromRecord, refundedCents - staffCents))
        refunds = [...recordEvent(recordCents), ...staffRows]
      } else if (rowEvents.length) {
        // No amount and no time on the record: the importer's rows are the refund (the whole total for a refunded
        // order), dated as the record; every staff refund keeps its own day.
        const importCents = Math.max(0, Math.min(refundedCents, total) - staffCents)
        refunds = [...recordEvent(importRows.length ? importCents : 0), ...staffRows]
      } else {
        refunds = recordEvent(refundedCents)
      }
      refunds.sort((a, b) => a.at.localeCompare(b.at))
    } else if (legacy) {
      refundedCents = rowsRefunded
      refunds = rowEvents
    } else {
      refundedCents = Math.min(toCents(r.refunded), total)
      refunds = rowEvents
    }
    // Captures. An imported order was captured when the old app says it was paid (the replayed capture
    // row only carries the import time).
    let captures = toEvents(r.captures)
    if (legacy && paid) {
      const paidAt = isoOrNull(r.legacy_paid_at) ?? placedAt
      captures = total > 0 ? [{ at: paidAt, day: dayKey(Date.parse(paidAt)), cents: total }] : []
    }
    // A flagged "partially refunded" import is labelled partial only while money is still owed back: with a refund time
    // and no amount it is the whole total, which is a full refund on the books.
    const refundState: RefundState =
      refundUnknown && legacyStatus === "partially_refunded" && refundedCents < total ? "partial" : refundStateOf(total, refundedCents)
    const abs = (v: unknown) => Math.abs(toCents(v))
    return {
      id: r.id,
      number: String(r.custom_display_id ?? r.display_id),
      placed_at: placedAt,
      day: dayKey(new Date(r.created_at).getTime()),
      status: r.status,
      // Native orders can inherit buyer-written legacy metadata from their cart.
      paid,
      total_cents: total,
      refunded_cents: refundedCents,
      captured_at: captures.length ? captures[captures.length - 1].at : null,
      refunded_at: refunds.length ? refunds[refunds.length - 1].at : null,
      captures,
      refunds,
      refund_unknown: refundUnknown,
      refund_state: refundState,
      items_cents: toCents(r.items),
      shipping_cents: toCents(r.shipping),
      tax_cents: toCents(r.tax),
      store_credit_cents: abs(r.store_credit),
      pm_discount_cents: abs(r.pm_discount),
      pm_fee_cents: abs(r.pm_fee),
      method: methodOf(r.provider_id ?? null, r.legacy_method ?? null, legacy),
      buyer_key: buyer,
      legacy,
      tester: r.tester === true,
      first_order: false,
      promotion_discount_cents: Math.max(0, toCents(r.promotion_discount)),
      payment_discount_cents: Math.max(0, toCents(r.payment_discount)),
    }
  })
  return markFirstOrders(facts)
}

export type TesterSets = { customerIds: ReadonlySet<string>; orderIds: ReadonlySet<string> }

/** Complete staff and imported tester exclusions. Lookup failures reject reports and clear their cache for retry. */
export async function loadTesterSets(scope: { resolve<T = unknown>(key: string): T }): Promise<TesterSets> {
  return loadTesterFilter(scope as never)
}

/** Adds staff-flagged testers to the old app's tester flag already on the facts. */
export function markTesters(facts: OrderFact[], sets: TesterSets): OrderFact[] {
  if (sets.customerIds.size === 0 && sets.orderIds.size === 0) return facts
  return facts.map((f) =>
    f.tester
      ? f
      : {
          ...f,
          tester: sets.orderIds.has(f.id) || (!!f.buyer_key?.startsWith("c:") && sets.customerIds.has(f.buyer_key.slice(2))),
        }
  )
}

/** The facts read now, with the staff and imported tester exclusions applied. No cache: for exports that must not lag. */
export async function loadOrderFactsFresh(scope: { resolve<T = unknown>(key: string): T }): Promise<OrderFact[]> {
  const [facts, sets] = await Promise.all([loadOrderFacts(dbOf(scope)), loadTesterSets(scope)])
  return markTesters(facts, sets)
}

type Cached = { at: number; promise: Promise<OrderFact[]>; failed?: boolean; invalidated?: boolean }
let cache: Cached | null = null
let inFlight: Cached | null = null
let latestLoad: Cached | null = null
const FRESH_INTERVAL_MS = 5_000

function startFactsLoad(scope: { resolve<T = unknown>(key: string): T }, now: number): Cached {
  const entry: Cached = { at: now, promise: loadOrderFactsFresh(scope) }
  cache = entry
  inFlight = entry
  latestLoad = entry
  entry.promise.then(() => {
    if (inFlight === entry) inFlight = null
  }, () => {
    entry.failed = true
    if (cache === entry) cache = null
    if (inFlight === entry) inFlight = null
  })
  return entry
}

/** Per-process cache (60 s), sharing any active read even when invalidated or past its TTL. */
export function cachedOrderFacts(scope: { resolve<T = unknown>(key: string): T }, now: number = Date.now()): Promise<OrderFact[]> {
  if (inFlight) {
    cache = inFlight
    return inFlight.promise
  }
  if (cache && !cache.invalidated && now - cache.at < FACTS_TTL_MS) return cache.promise
  return startFactsLoad(scope, now).promise
}

/** When the cached facts of THIS process were read (ISO), for the "as of" stamp; null before the first read. */
export function factsGeneratedAt(): string | null {
  return cache ? new Date(cache.at).toISOString() : null
}

/** Per-process refresh admission: share active loads and permit at most one forced load per five seconds. */
export function freshOrderFacts(scope: { resolve<T = unknown>(key: string): T }, now: number = Date.now()): Promise<OrderFact[]> {
  if (inFlight) {
    cache = inFlight
    return inFlight.promise
  }
  if (latestLoad && now - latestLoad.at < FRESH_INTERVAL_MS) {
    if (!latestLoad.failed) cache = latestLoad
    return latestLoad.promise
  }
  return startFactsLoad(scope, now).promise
}

export function clearFactsCache() {
  // Admission and the last read survive invalidation, but ordinary reads must not cache that snapshot again.
  if (cache) cache.invalidated = true
  if (inFlight) inFlight.invalidated = true
  cache = null
}

export type TopRow = { key: string; title: string; units: number; revenue_cents: number }

/**
 * Units and line revenue (unit price x quantity, before order-level discounts and
 * shipping) per product and per variant, for the given orders, in one query.
 */
export async function loadTopLines(
  db: KnexLike,
  orderIds: string[],
  limit = 10
): Promise<{ products: TopRow[]; variants: TopRow[] }> {
  if (orderIds.length === 0) return { products: [], variants: [] }
  const ids = pgArray(orderIds)
  const rows = rowsOf(
    await db.raw(
      `select li.product_id, li.variant_id, max(li.product_title) as product_title, max(li.variant_title) as variant_title,
              sum(oi.quantity)::float8 as units, sum(oi.quantity * li.unit_price)::numeric as revenue
         from order_item oi
         join "order" o on o.id = oi.order_id and oi.version = o.version
         join order_line_item li on li.id = oi.item_id
        where oi.order_id = any(?::text[]) and oi.deleted_at is null
        group by li.product_id, li.variant_id`,
      [ids]
    )
  )
  const products = new Map<string, TopRow>()
  const variants: TopRow[] = []
  for (const r of rows) {
    const revenue = toCents(r.revenue)
    const units = Number(r.units)
    const pKey = r.product_id ?? `title:${r.product_title}`
    const p = products.get(pKey) ?? { key: pKey, title: r.product_title ?? "Unknown product", units: 0, revenue_cents: 0 }
    p.units += units
    p.revenue_cents += revenue
    products.set(pKey, p)
    variants.push({
      key: r.variant_id ?? `title:${r.product_title}:${r.variant_title}`,
      title: `${r.product_title ?? "Unknown product"}${r.variant_title ? ` - ${r.variant_title}` : ""}`,
      units,
      revenue_cents: revenue,
    })
  }
  const byRevenue = (a: TopRow, b: TopRow) => b.revenue_cents - a.revenue_cents || b.units - a.units || a.title.localeCompare(b.title)
  return { products: [...products.values()].sort(byRevenue).slice(0, limit), variants: variants.sort(byRevenue).slice(0, limit) }
}
