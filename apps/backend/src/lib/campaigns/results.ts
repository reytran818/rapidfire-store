import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { NOT_IMPORTED_SQL } from "../staff/imported-sql"

/** Association only: orders after a successful send, never proof that the email caused a purchase. */
export const CAMPAIGN_RESULTS_SQL = `
with campaigns as (
  select resource_id as campaign_id, max(created_at) as latest_send_at,
         count(distinct lower("to")) filter (where status = 'success')::int as sent,
         count(*) filter (where status = 'failure')::int as failed,
         count(*) filter (where status = 'pending')::int as pending
    from notification
   where deleted_at is null and resource_type = 'campaign' and template = 'store-news'
   group by resource_id
), recipients as (
  select resource_id as campaign_id, lower("to") as email, min(created_at) as sent_at
    from notification
   where deleted_at is null and resource_type = 'campaign' and template = 'store-news' and status = 'success'
   group by resource_id, lower("to")
), results as (
  select r.campaign_id, count(distinct o.id)::int as orders
    from recipients r join "order" o on lower(o.email) = r.email
   where o.created_at >= r.sent_at and o.created_at < r.sent_at + (? * interval '1 day')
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
   group by r.campaign_id
)
select c.campaign_id, c.sent, c.failed, c.pending, coalesce(r.orders, 0)::int as orders from campaigns c
  left join results r on r.campaign_id = c.campaign_id
 order by c.latest_send_at desc, c.campaign_id limit ?`

export async function loadCampaignResults(db: Pick<KnexLike, "raw">, days: number, limit: number) {
  return rowsOf(await db.raw(CAMPAIGN_RESULTS_SQL, [days, limit]))
}
