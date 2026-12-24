import { rowsOf, type KnexLike } from "./ledger-store"

/** Stock removal is an inventory movement, never an order, demand or revenue. */
export async function loadRemovals(db: KnexLike, range: { from: string; to: string; location_id?: string; calendar_days?: boolean }) {
  const amount = `(m.stocked_before - m.stocked_after) * case when m.created_at < (ii.metadata ->> 'stock_converted_at')::timestamptz then coalesce((ii.metadata ->> 'stock_conversion_factor')::numeric, 1) else 1 end`
  return rowsOf(await db.raw(`select m.inventory_item_id, max(m.sku) as sku, max(m.item_title) as title,
      m.metadata ->> 'removal_reason' as removal_reason,
      case when ii.metadata ->> 'stock_unit' = 'half_gram' then 'g' else 'units' end as unit,
      sum(${amount})::float8 as quantity,
      (sum(${amount}) / case when ii.metadata ->> 'stock_unit' = 'half_gram' then 2 else 1 end)::float8 as display_quantity
    from inventory_movement m left join inventory_item ii on ii.id = m.inventory_item_id
    where (m.reason = 'stock_removed' or (m.reason = 'restock_rollback' and m.metadata ->> 'removal_reason' is not null))
      ${range.calendar_days ? "and (m.created_at at time zone 'America/Los_Angeles')::date >= ?::date and (m.created_at at time zone 'America/Los_Angeles')::date <= ?::date" : "and m.created_at >= ?::timestamptz and m.created_at < ?::timestamptz"}
      ${range.location_id ? "and m.location_id = ?" : ""}
    group by m.inventory_item_id, m.metadata ->> 'removal_reason', ii.metadata ->> 'stock_unit'
    order by m.inventory_item_id`, [range.from, range.to, ...(range.location_id ? [range.location_id] : [])])) as Array<{ inventory_item_id: string; sku: string | null; title: string | null; removal_reason: string | null; unit: string; quantity: number; display_quantity: number }>
}
