import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { pgArray } from "../inventory/settle"
import type { CustomerRow, OrderExportRow } from "./csv"
import type { OrderFact } from "../reports/types"

export const MAX_EXPORT_ROWS = 50_000

export async function loadCustomers(db: KnexLike): Promise<CustomerRow[]> {
  const rows = rowsOf(
    await db.raw(
      `select c.id, c.email, c.first_name, c.last_name, c.phone, c.has_account, c.created_at, la.tier
         from customer c
         left join loyalty_account la on la.customer_id = c.id and la.deleted_at is null
        where c.deleted_at is null
        order by c.created_at asc
        limit ?`,
      [MAX_EXPORT_ROWS]
    )
  )
  return rows.map((r) => ({
    id: r.id,
    email: r.email ?? null,
    first_name: r.first_name ?? null,
    last_name: r.last_name ?? null,
    phone: r.phone ?? null,
    has_account: r.has_account === true,
    created_at: new Date(r.created_at).toISOString(),
    tier: r.tier ?? null,
  }))
}

/** Shipping details and a one-line item summary for the given facts, in two set-based queries. */
export async function loadOrderExportRows(db: KnexLike, facts: OrderFact[]): Promise<OrderExportRow[]> {
  if (facts.length === 0) return []
  const ids = pgArray(facts.map((f) => f.id))
  const [orders, items] = await Promise.all([
    db.raw(
      `select o.id, o.email, a.first_name, a.last_name, a.city, a.province, a.postal_code
         from "order" o left join order_address a on a.id = o.shipping_address_id
        where o.id = any(?::text[])`,
      [ids]
    ),
    db.raw(
      `select oi.order_id,
              string_agg(oi.quantity::int || ' x ' || li.product_title || coalesce(' (' || li.variant_title || ')', ''), '; ' order by li.product_title) as summary
         from order_item oi
         join "order" o on o.id = oi.order_id and oi.version = o.version
         join order_line_item li on li.id = oi.item_id
        where oi.order_id = any(?::text[]) and oi.deleted_at is null
        group by oi.order_id`,
      [ids]
    ),
  ])
  const byOrder = new Map(rowsOf(orders).map((r) => [r.id as string, r]))
  const summary = new Map(rowsOf(items).map((r) => [r.order_id as string, r.summary as string]))
  return facts.map((fact) => {
    const o = byOrder.get(fact.id)
    const name = [o?.first_name, o?.last_name].filter(Boolean).join(" ")
    return {
      fact,
      email: o?.email ?? null,
      ship_name: name || null,
      ship_city: o?.city ?? null,
      ship_state: o?.province ?? null,
      ship_postal: o?.postal_code ?? null,
      items: summary.get(fact.id) ?? "",
    }
  })
}
