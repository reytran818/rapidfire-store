import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { NOT_IMPORTED_SQL } from "../staff/imported-sql"

// Historical applied costs, grouped by currency. These are original applied amounts, not refund allocations or a forecast.
// Each relation is aggregated separately so several adjustments and credit lines cannot multiply one another.
export const IMPACT_SQL = `
with paid as (
  select o.* from "order" o
   where o.created_at >= ?::timestamptz and o.created_at < ?::timestamptz
     and o.deleted_at is null and o.status <> 'canceled' and o.is_draft_order = false
     and ${NOT_IMPORTED_SQL}
     and not exists (select 1 from staff_flag sf where sf.deleted_at is null and sf.flag = 'tester'
       and ((sf.target_type = 'order' and sf.target_id = o.id)
         or (sf.target_type = 'customer' and sf.target_id = o.customer_id)))
     and not exists (select 1 from loyalty_account la where la.customer_id = o.customer_id
       and la.deleted_at is null and la.metadata -> 'legacy_internal' ->> 'is_tester' = 'true')
     and exists (select 1 from order_payment_collection opc
       join payment_collection pc on pc.id = opc.payment_collection_id and pc.deleted_at is null
       where opc.order_id = o.id and opc.deleted_at is null and pc.status = 'completed')
), costs as (
  select o.currency_code,
    round(100 * (coalesce((select sum(a.amount) from order_item oi
      join order_line_item_adjustment a on a.item_id = oi.item_id and a.deleted_at is null
      where oi.order_id = o.id and oi.version = o.version and oi.deleted_at is null
        and a.version = oi.version), 0)
      + coalesce((select sum(a.amount) from order_shipping os
        join order_shipping_method_adjustment a on a.shipping_method_id = os.shipping_method_id and a.deleted_at is null
        where os.order_id = o.id and os.version = o.version and os.deleted_at is null
          and os.return_id is null and os.claim_id is null and os.exchange_id is null
          and a.version = os.version), 0))) as promotion,
    coalesce((select round(100 * sum(c.amount)) from order_credit_line c
      where c.order_id = o.id and c.deleted_at is null and c.reference = 'payment_method_discount'
        and c.version = o.version), 0) as discount,
    coalesce((select round(-100 * sum(c.amount)) from order_credit_line c
      where c.order_id = o.id and c.deleted_at is null and c.reference = 'payment_method_fee'
        and c.version = o.version), 0) as fee,
    coalesce((select round(100 * sum(c.amount)) from order_credit_line c
      where c.order_id = o.id and c.deleted_at is null and c.reference = 'store-credit'
        and c.version = o.version), 0) as credit
    from paid o
)
select currency_code, count(*)::int as orders,
  coalesce(sum(promotion), 0)::float8 as promotion_discount_cents,
  coalesce(sum(discount), 0)::float8 as payment_discount_cents,
  coalesce(sum(fee), 0)::float8 as payment_fee_cents,
  coalesce(sum(credit), 0)::float8 as store_credit_cents,
  count(*) filter (where promotion > 0)::int as promotion_orders,
  count(*) filter (where discount > 0)::int as payment_discount_orders,
  count(*) filter (where fee > 0)::int as payment_fee_orders,
  count(*) filter (where credit > 0)::int as store_credit_orders
 from costs group by currency_code order by currency_code`

export async function loadDealImpact(db: Pick<KnexLike, "raw">, days: number, now = Date.now()) {
  const from = new Date(now - days * 86_400_000).toISOString()
  const to = new Date(now).toISOString()
  return { from, to, currencies: rowsOf(await db.raw(IMPACT_SQL, [from, to])) }
}
