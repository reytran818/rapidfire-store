import { type KnexLike, rowsOf } from "../../inventory/ledger-store"
import { BUSINESS_TZ } from "../../visitor-tracking/config"
import type { DeliveredRow, DispatchRow, NoteRow, SearchDay, StockDay, SuppressionRow, VisitorWeek } from "./metrics"

// Bounded reads for the flywheel page: every query is limited to the weeks asked for (at most 26).
// Timestamps go back as ISO strings; the maths is in metrics.ts.

type Range = { start: Date; end: Date }
const iso = (v: unknown) => new Date(v as string).toISOString()

export const REMINDER_TEMPLATES = ["abandoned-cart-1", "abandoned-cart-2"]
/** The welcome email is promotional only while a welcome code is set (otherwise it is a plain account email). */
export const WELCOME_TEMPLATE_ID = "welcome"

export async function loadVisitorWeeks(db: KnexLike, r: Range): Promise<VisitorWeek[]> {
  const rows = rowsOf(
    await db.raw(
      `select to_char(date_trunc('week', e.occurred_at at time zone ?), 'YYYY-MM-DD') as week,
              count(distinct e.visitor_id)::int as visitors,
              (count(distinct e.visitor_id) filter (where e.type = 'purchase'))::int as buyers
         from visitor_event e
        where e.deleted_at is null and e.occurred_at >= ? and e.occurred_at < ?
        group by 1`,
      [BUSINESS_TZ, r.start, r.end]
    )
  )
  return rows.map((x) => ({ week: x.week as string, visitors: Number(x.visitors), buyers: Number(x.buyers) }))
}

/** First capture and first shipment per order (the minimum over ALL active fulfilments, then filtered to the range, so a split order is dated by its first parcel). Native paid orders only (caller filters testers). */
export async function loadDispatchRows(db: KnexLike, r: Range): Promise<Array<DispatchRow & { order_id: string }>> {
  const rows = rowsOf(
    await db.raw(
      `select o.id as order_id, min(c.created_at) as captured_at, min(f.shipped_at) as shipped_at
         from "order" o
         join order_payment_collection opc on opc.order_id = o.id and opc.deleted_at is null
         join payment p on p.payment_collection_id = opc.payment_collection_id and p.deleted_at is null
         join capture c on c.payment_id = p.id and c.deleted_at is null and c.created_by is distinct from 'convex-import'
         join order_fulfillment ofl on ofl.order_id = o.id and ofl.deleted_at is null
         join fulfillment f on f.id = ofl.fulfillment_id and f.deleted_at is null and f.canceled_at is null
                           and f.shipped_at is not null
        where o.deleted_at is null and o.is_draft_order = false and o.status <> 'canceled'
        group by o.id
       having min(f.shipped_at) >= ? and min(f.shipped_at) < ?`,
      [r.start, r.end]
    )
  )
  return rows.map((x) => ({ order_id: x.order_id as string, captured_at: iso(x.captured_at), shipped_at: iso(x.shipped_at) }))
}

/** Orders whose every active fulfilment is delivered, with the booked window end. */
export async function loadDeliveredRows(db: KnexLike, r: Range): Promise<Array<DeliveredRow & { order_id: string }>> {
  const rows = rowsOf(
    await db.raw(
      `select h.order_id, max(f.delivered_at) as delivered_at, h."end" as window_end
         from delivery_hold h
         join "order" o on o.id = h.order_id and o.deleted_at is null and o.status <> 'canceled'
         join order_fulfillment ofl on ofl.order_id = o.id and ofl.deleted_at is null
         join fulfillment f on f.id = ofl.fulfillment_id and f.deleted_at is null and f.canceled_at is null
        where h.deleted_at is null and h.released_at is null and h.order_id is not null
        group by h.order_id, h."end"
       having count(*) > 0 and count(*) filter (where f.delivered_at is null) = 0
          and max(f.delivered_at) >= ? and max(f.delivered_at) < ?`,
      [r.start, r.end]
    )
  )
  return rows.map((x) => ({ order_id: x.order_id as string, delivered_at: iso(x.delivered_at), window_end: iso(x.window_end) }))
}

export async function loadDeliveryEnabled(db: KnexLike): Promise<boolean> {
  const rows = rowsOf(await db.raw(`select data ->> 'enabled' as enabled from delivery_setting where scope = 'global' and deleted_at is null limit 1`))
  return rows[0]?.enabled === "true"
}

export async function loadStockDays(db: KnexLike, fromDay: string, toDay: string): Promise<StockDay[]> {
  const rows = rowsOf(
    await db.raw(
      `select day, count(*)::int as total, (count(*) filter (where available <= 0))::int as out
         from forecast_stock_day where deleted_at is null and day >= ? and day <= ? group by day`,
      [fromDay, toDay]
    )
  )
  return rows.map((x) => ({ day: x.day as string, total: Number(x.total), out: Number(x.out) }))
}

export async function loadSearchDays(db: KnexLike, fromDay: string, toDay: string): Promise<SearchDay[]> {
  const rows = rowsOf(
    await db.raw(
      `select day, (sum(zero_result) + sum(low_result))::int as count
         from search_demand where deleted_at is null and day >= ? and day <= ? group by day`,
      [fromDay, toDay]
    )
  )
  return rows.map((x) => ({ day: x.day as string, count: Number(x.count) }))
}

/** Order notes only. Bodies are never read. */
export async function loadOrderNotes(db: KnexLike, r: Range): Promise<NoteRow[]> {
  const rows = rowsOf(
    await db.raw(
      `select target_id, kind, created_at from staff_note
        where deleted_at is null and target_type = 'order' and created_at >= ? and created_at < ?`,
      [r.start, r.end]
    )
  )
  return rows.map((x) => ({ target_id: x.target_id as string, kind: x.kind as string, created_at: iso(x.created_at) }))
}

export async function loadWelcomeIsPromotional(db: KnexLike): Promise<boolean> {
  const rows = rowsOf(await db.raw(`select welcome_coupon_code from email_lifecycle_setting where deleted_at is null limit 1`))
  return typeof rows[0]?.welcome_coupon_code === "string" && rows[0].welcome_coupon_code.trim() !== ""
}

export async function loadMarketingSends(db: KnexLike, r: Range, includeWelcome = false): Promise<string[]> {
  const templates = includeWelcome ? [...REMINDER_TEMPLATES, WELCOME_TEMPLATE_ID] : REMINDER_TEMPLATES
  const rows = rowsOf(
    await db.raw(
      `select created_at from notification
        where deleted_at is null and status = 'success' and template = any(?::text[]) and created_at >= ? and created_at < ?`,
      [`{${templates.join(",")}}`, r.start, r.end]
    )
  )
  return rows.map((x) => iso(x.created_at))
}

export async function loadSuppressions(db: KnexLike, r: Range): Promise<SuppressionRow[]> {
  const rows = rowsOf(
    await db.raw(
      `select created_at, reason from email_suppression
        where deleted_at is null and reason in ('unsubscribed', 'complaint') and created_at >= ? and created_at < ?`,
      [r.start, r.end]
    )
  )
  return rows.map((x) => ({ created_at: iso(x.created_at), reason: x.reason as string }))
}
