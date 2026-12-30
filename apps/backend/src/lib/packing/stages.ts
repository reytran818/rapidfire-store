import { isFullyRefunded, isOrderPaid, paymentMoneyJsonSql, PAID_CHECK_TOTAL_SQL, type GuardedPayment } from "../../modules/cashapp-payment/lib/fulfillment-guard"
import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { pgArray } from "../inventory/settle"
import { NOT_IMPORTED_SQL } from "../staff/imported-sql"

// Where every open order stands, for the order-stage report and the "late" list (audit F5, F6).
// An order is in exactly ONE stage, judged by the fulfillment guard's paid rule (isOrderPaid), never by a status string:
//   awaiting_payment  not paid (Cash App not marked paid, crypto verified but not captured, a card not captured)
//   paid_unpacked     paid, some unit not fulfilled yet
//   packed_unshipped  paid, every unit fulfilled, a fulfillment still waiting to be marked shipped
//   shipped           paid, nothing left to pack and nothing waiting to ship
// Late = paid_unpacked or packed_unshipped for more than `lateHours` since payment (since placement when no payment was
// captured, a free order). The threshold is an owner decision (docs/owner-decisions.md); the default is a query value.

export const STAGES = ["awaiting_payment", "paid_unpacked", "packed_unshipped", "shipped"] as const
export type Stage = (typeof STAGES)[number]

export const DEFAULT_LATE_HOURS = 24
export const MAX_STAGE_ORDERS = 2000
export const MAX_LATE_LISTED = 200

// Work still to do: a unit to pack, a fulfillment to ship, or money not captured on an order that is not free. An order with none
// of these is `shipped`. Medusa leaves a shipped order `pending` until someone completes it, so shipped orders pile up forever:
// the report query filters them out in SQL (they would push the newest, most important orders past the cap) and counts them apart.
const OPEN_WORK = "(units_to_pack > 0 or open_fulfillments > 0 or uncaptured > 0 or (paid_at is null and total is distinct from 0))"

// One live row set feeds the guard's JSON, the SQL paid predicate and the wait timestamp.
// raw_amount ?? amount: SQL NULL and JSON null fall back; an object with a null value does not.
// Inline the relation so each order can use index lookups instead of rescanning every payment.
// The provider names a payment awaiting capture. No eligible payment yields NULL (summarized as "none").
const stageSql = (idFilter: string, statuses: string, rowFilter: string, tail: string) => `with live_payments as not materialized (
         select opc.order_id, p.*,
                (case when p.raw_amount is null or p.raw_amount = 'null'::jsonb then p.amount
                      else (p.raw_amount ->> 'value')::numeric end) > 0 as positive_amount
           from order_payment_collection opc
           join payment p on p.payment_collection_id = opc.payment_collection_id and p.deleted_at is null
           join payment_collection pc on pc.id = opc.payment_collection_id and pc.deleted_at is null
          where opc.deleted_at is null
       ) select * from (select o.id, o.display_id, o.custom_display_id, o.created_at, o.status,
              sum(oi.quantity - oi.fulfilled_quantity)::float8 as units_to_pack,
              ${PAID_CHECK_TOTAL_SQL.replace("= ?", "= o.id")} as total,
              (select count(*) from live_payments p
                where p.order_id = o.id and p.positive_amount and p.captured_at is null and p.canceled_at is null)::int as uncaptured,
              (select max(p.captured_at) from live_payments p
                where p.order_id = o.id and p.positive_amount and p.canceled_at is null) as paid_at,
              (select coalesce(json_agg(json_build_object('provider_id', p.provider_id, 'amount', p.amount, 'raw_amount', p.raw_amount,
                                                          'captured_at', p.captured_at, 'canceled_at', p.canceled_at, ${paymentMoneyJsonSql("p")})), '[]'::json)
                 from live_payments p where p.order_id = o.id) as payments,
              (select p.provider_id from live_payments p
                where p.order_id = o.id and p.positive_amount and p.captured_at is null and p.canceled_at is null
                order by p.created_at desc nulls last, p.provider_id asc nulls last limit 1) as provider_id,
              (select count(*) from order_fulfillment ofl
                 join fulfillment f on f.id = ofl.fulfillment_id and f.deleted_at is null
                where ofl.order_id = o.id and ofl.deleted_at is null and f.canceled_at is null and f.shipped_at is null)::int as open_fulfillments
         from "order" o
         join order_item oi on oi.order_id = o.id and oi.version = o.version and oi.deleted_at is null
        where o.deleted_at is null and o.is_draft_order = false and o.status not in (${statuses})
          and ${NOT_IMPORTED_SQL}
          ${idFilter}
        group by o.id) s
        ${rowFilter}
        ${tail}`

const LIST_STATUSES = "'canceled', 'draft', 'archived', 'completed'"
// For given ids (the packing list) a completed order with unfulfilled lines is still a real order: it matches loadPackLines.
const IDS_STATUSES = "'canceled', 'draft', 'archived'"

export type StagedOrder = {
  id: string
  number: string
  order_status: string
  paid: boolean
  stage: Stage
  placed_at: string
  paid_at: string | null
  provider_id: string | null
  hours_waiting: number
  late: boolean
}

/** The stage of one order. Pure. */
export function stageOf(input: { paid: boolean; unitsToPack: number; openFulfillments: number }): Stage {
  if (!input.paid) return "awaiting_payment"
  if (input.unitsToPack > 0) return "paid_unpacked"
  if (input.openFulfillments > 0) return "packed_unshipped"
  return "shipped"
}

export async function loadOrderStages(
  db: KnexLike,
  options: { now?: Date; lateHours?: number; orderIds?: string[] } = {}
): Promise<{ orders: StagedOrder[]; truncated: boolean; shipped_count: number }> {
  const now = options.now ?? new Date()
  const lateHours = options.lateHours ?? DEFAULT_LATE_HOURS
  const order = "order by created_at asc, id asc limit ?"
  const rows = rowsOf(
    options.orderIds
      ? await db.raw(stageSql("and o.id = any(?::text[])", IDS_STATUSES, "", order), [pgArray(options.orderIds), MAX_STAGE_ORDERS + 1])
      : await db.raw(stageSql("", LIST_STATUSES, `where ${OPEN_WORK}`, order), [MAX_STAGE_ORDERS + 1])
  )
  // Orders left out of the list because nothing remains to do (paid and shipped): counted, not loaded.
  const shipped_count = options.orderIds
    ? 0
    : Number(rowsOf(await db.raw(`select count(*)::int as n from (${stageSql("", LIST_STATUSES, `where not ${OPEN_WORK}`, "")}) t`, []))[0]?.n ?? 0)
  const truncated = rows.length > MAX_STAGE_ORDERS
  // An order refunded in full has nothing left to pack or ship: it is in no stage (the list view only; the packing list
  // asks by id and drops such an order itself, with its reason).
  const listed = options.orderIds
    ? rows
    : rows.filter((r) => !isFullyRefunded({ total: r.total, payment_collections: [{ payments: (r.payments as GuardedPayment[] | null) ?? [] }] }))
  const orders = listed.slice(0, MAX_STAGE_ORDERS).map((r) => {
    const paid = isOrderPaid({
      total: r.total,
      payment_collections: [{ payments: (r.payments as GuardedPayment[] | null) ?? [] }],
    })
    const stage = stageOf({ paid, unitsToPack: Number(r.units_to_pack), openFulfillments: Number(r.open_fulfillments) })
    const placed = new Date(r.created_at)
    const paidAt = r.paid_at ? new Date(r.paid_at) : null
    const since = (paidAt ?? placed).getTime()
    const hoursWaiting = Math.max(0, Math.round(((now.getTime() - since) / 3_600_000) * 10) / 10)
    return {
      id: r.id as string,
      number: String(r.custom_display_id ?? r.display_id),
      order_status: String(r.status),
      paid,
      stage,
      placed_at: placed.toISOString(),
      paid_at: paidAt ? paidAt.toISOString() : null,
      provider_id: (r.provider_id as string | null) ?? null,
      hours_waiting: hoursWaiting,
      late: (stage === "paid_unpacked" || stage === "packed_unshipped") && hoursWaiting > lateHours,
    }
  })
  return { orders, truncated, shipped_count }
}

/** Counts per stage, awaiting payment per provider, and the late orders (longest wait first). Ids and counts only. */
export function summarizeStages(orders: StagedOrder[], shippedCount = 0) {
  const counts = { awaiting_payment: 0, paid_unpacked: 0, packed_unshipped: 0, shipped: shippedCount, late: 0 }
  const awaiting_by_provider: Record<string, number> = {}
  for (const o of orders) {
    counts[o.stage] += 1
    if (o.late) counts.late += 1
    if (o.stage === "awaiting_payment") {
      const key = o.provider_id ?? "none"
      awaiting_by_provider[key] = (awaiting_by_provider[key] ?? 0) + 1
    }
  }
  const late = orders
    .filter((o) => o.late)
    .sort((a, b) => b.hours_waiting - a.hours_waiting || a.id.localeCompare(b.id))
    .slice(0, MAX_LATE_LISTED)
    .map((o) => ({
      id: o.id,
      number: o.number,
      stage: o.stage,
      placed_at: o.placed_at,
      paid_at: o.paid_at,
      hours_waiting: o.hours_waiting,
    }))
  return { counts, awaiting_by_provider, late }
}
