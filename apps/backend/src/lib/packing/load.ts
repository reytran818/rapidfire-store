import { fullyRefundedSql, isOrderPaid, PAID_CHECK_TOTAL_SQL, type GuardedPayment } from "../../modules/cashapp-payment/lib/fulfillment-guard"
import { NOT_IMPORTED_SQL } from "../staff/imported-sql"
import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { pgArray } from "../inventory/settle"
import type { PackLine } from "./group"

export const MAX_PACK_ORDERS = 200

/**
 * Orders that still have something to pack: open (not canceled, completed or a draft), not imported history, some
 * line not fully fulfilled. One page, oldest first, with the total count of all such orders. `paid` is the
 * fulfillment guard's rule.
 */
function packableOrdersSql(paidFilter: string) {
  return `select o.id, o.display_id, o.custom_display_id, o.created_at, o.status, count(*) over () as total_count,
              sum(oi.quantity - oi.fulfilled_quantity)::float8 as units_to_pack,
              ${PAID_CHECK_TOTAL_SQL.replace("= ?", "= o.id")}
                as total,
              (select max(p.captured_at) from order_payment_collection opc
                 join payment p on p.payment_collection_id = opc.payment_collection_id and p.deleted_at is null
                where opc.order_id = o.id and opc.deleted_at is null and p.captured_at is not null and p.canceled_at is null) as paid_at,
              (select coalesce(json_agg(json_build_object('provider_id', p.provider_id, 'amount', p.amount, 'raw_amount', p.raw_amount,
                                                          'captured_at', p.captured_at, 'canceled_at', p.canceled_at)), '[]'::json)
                 from order_payment_collection opc
                 join payment p on p.payment_collection_id = opc.payment_collection_id and p.deleted_at is null
                 join payment_collection pc on pc.id = opc.payment_collection_id and pc.deleted_at is null
                where opc.order_id = o.id and opc.deleted_at is null) as payments,
              (select p.provider_id from order_payment_collection opc
                 join payment p on p.payment_collection_id = opc.payment_collection_id and p.deleted_at is null
                where opc.order_id = o.id and opc.deleted_at is null order by (p.canceled_at is not null), p.created_at desc limit 1) as provider_id
         from "order" o
         join order_item oi on oi.order_id = o.id and oi.version = o.version and oi.deleted_at is null
        where o.deleted_at is null and o.is_draft_order = false and o.status not in ('canceled', 'draft', 'archived', 'completed')
          -- orders imported from the previous app are history: never something to pack
          and ${NOT_IMPORTED_SQL}
          -- an order refunded in full has nothing to pack (fullyRefundedSql is the SQL twin of isFullyRefunded)
          and not ${fullyRefundedSql("o")}
          ${paidFilter}
        group by o.id
       having sum(oi.quantity - oi.fulfilled_quantity) > 0
        order by o.created_at asc, o.id asc
        limit ? offset ?`
}

/** The unfiltered query (the guard parity test reads it); two placeholders: limit and offset. */
export const PACKABLE_ORDERS_SQL = packableOrdersSql("")

// paidOnly filters in SQL by the fulfillment guard's rule (orderPaymentBlock), never by the collection status, so the
// count, the page and the per-row `paid` flag agree: a live (not canceled) payment with a positive amount that is not
// captured blocks; otherwise a live captured positive payment, or a known original order total of exactly zero, is paid.
// Match the guard's raw_amount ?? amount precedence, including an explicit JSON null.
// A present raw object with a null value is not a reason to use the numeric mirror.
const PAYMENT_AMOUNT_SQL = "(case when p2.raw_amount is null or p2.raw_amount = 'null'::jsonb then p2.amount else (p2.raw_amount ->> 'value')::numeric end)"
const LIVE_PAYMENT_EXISTS = (extra: string) => `exists (select 1 from order_payment_collection opc2
                     join payment p2 on p2.payment_collection_id = opc2.payment_collection_id and p2.deleted_at is null
                    join payment_collection pc2 on pc2.id = opc2.payment_collection_id and pc2.deleted_at is null
                    where opc2.order_id = o.id and opc2.deleted_at is null and p2.canceled_at is null and ${PAYMENT_AMOUNT_SQL} > 0 ${extra})`
export const PAID_ONLY_FILTER = `and not ${LIVE_PAYMENT_EXISTS("and p2.captured_at is null")}
          and (${LIVE_PAYMENT_EXISTS("and p2.captured_at is not null")}
               or ${PAID_CHECK_TOTAL_SQL.replace("= ?", "= o.id")} = 0)`

export async function loadPackableOrders(db: KnexLike, page: { limit: number; offset: number; paidOnly?: boolean }) {
  const sql = page.paidOnly ? packableOrdersSql(PAID_ONLY_FILTER) : PACKABLE_ORDERS_SQL
  const rows = rowsOf(await db.raw(sql, [page.limit, page.offset]))
  const orders = rows.map((r) => ({
    id: r.id as string,
    number: String(r.custom_display_id ?? r.display_id),
    placed_at: new Date(r.created_at).toISOString(),
    units_to_pack: Number(r.units_to_pack),
    paid_at: r.paid_at ? new Date(r.paid_at).toISOString() : null,
    // The same rule the fulfillment guard applies (a captured payment, or a zero original order total, PAID_CHECK_TOTAL_SQL), not the collection status.
    paid: isOrderPaid({
      total: r.total,
      payment_collections: [{ payments: (r.payments as GuardedPayment[] | null) ?? [] }],
    }),
    provider_id: (r.provider_id as string | null) ?? null,
  }))
  // The window count is on every row; an empty page (offset past the end) reports 0.
  return { orders, count: rows.length ? Number(rows[0].total_count) : 0 }
}

/** The not-yet-fulfilled lines of the given orders, with category and brand, in one query. */
export async function loadPackLines(db: KnexLike, orderIds: string[]): Promise<PackLine[]> {
  if (orderIds.length === 0) return []
  const rows = rowsOf(
    await db.raw(
      `select oi.order_id, coalesce(o.custom_display_id, o.display_id::text) as order_number,
              li.product_id, li.variant_id, li.product_title, li.variant_title, v.sku,
              (select pc.name from product_category_product pcp join product_category pc on pc.id = pcp.product_category_id
                where pcp.product_id = li.product_id order by pc.name limit 1) as category,
              (select sp.brands[1] from product_product_strain_strain_profile l
                 join strain_profile sp on sp.id = l.strain_profile_id and sp.deleted_at is null
                where l.product_id = li.product_id and l.deleted_at is null limit 1) as brand,
              (oi.quantity - oi.fulfilled_quantity)::float8 as quantity
         from order_item oi
         join "order" o on o.id = oi.order_id and oi.version = o.version
         join order_line_item li on li.id = oi.item_id
         left join product_variant v on v.id = li.variant_id
        where oi.order_id = any(?::text[]) and oi.deleted_at is null and oi.quantity > oi.fulfilled_quantity
          -- a canceled, draft or archived order is never packed, whatever id the caller sends, and imported history never is
          and o.deleted_at is null and o.is_draft_order = false and o.status not in ('canceled', 'draft', 'archived')
          and ${NOT_IMPORTED_SQL}`,
      [pgArray(orderIds)]
    )
  )
  return rows.map((r) => ({
    order_id: r.order_id,
    order_number: String(r.order_number),
    product_id: r.product_id ?? null,
    variant_id: r.variant_id ?? null,
    product_title: r.product_title ?? "Item",
    variant_title: r.variant_title ?? null,
    sku: r.sku ?? null,
    category: r.category ?? null,
    brand: r.brand ?? null,
    quantity: Number(r.quantity),
  }))
}
