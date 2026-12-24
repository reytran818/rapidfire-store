import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { pgArray } from "../costing/store"
import { BUSINESS_TZ } from "../visitor-tracking/config"
import type { Dimensions } from "./overview"
import { shiftDay } from "./range"

// Bounded, set-based reads for the Dashboard overview. Never a name, email or address: products, shipping method
// names and visitor counts only.

/** Brand (strain profile's first brand slug) and first category name per product, the packing list's rule. */
export async function loadProductDimensions(db: KnexLike, productIds: string[]): Promise<Dimensions> {
  const ids = productIds.filter((id) => !id.startsWith("title:"))
  if (ids.length === 0) return new Map()
  const rows = rowsOf(
    await db.raw(
      `select p.id,
              (select pc.name from product_category_product pcp join product_category pc on pc.id = pcp.product_category_id and pc.deleted_at is null
                where pcp.product_id = p.id order by pc.name limit 1) as category,
              (select sp.brands[1] from product_product_strain_strain_profile l
                 join strain_profile sp on sp.id = l.strain_profile_id and sp.deleted_at is null
                where l.product_id = p.id and l.deleted_at is null limit 1) as brand
         from product p
        where p.id = any(?::text[])`,
      [pgArray(ids)]
    )
  )
  return new Map(rows.map((r) => [r.id as string, { brand: (r.brand as string | null) || null, category: (r.category as string | null) || null }]))
}

/** The shipping method name of each order's current version (first by name when several). */
export async function loadShippingLabels(db: KnexLike, orderIds: string[]): Promise<Map<string, string>> {
  if (orderIds.length === 0) return new Map()
  const rows = rowsOf(
    await db.raw(
      `select os.order_id, min(sm.name) as name
         from order_shipping os join "order" o on o.id = os.order_id and o.version = os.version
         join order_shipping_method sm on sm.id = os.shipping_method_id
        where os.order_id = any(?::text[]) and os.deleted_at is null
        group by os.order_id`,
      [pgArray(orderIds)]
    )
  )
  return new Map(rows.filter((r) => r.name).map((r) => [r.order_id as string, String(r.name)]))
}

/** Distinct visitors and visitors with a purchase event over inclusive LA days (the flywheel's conversion rule). */
export async function loadVisitorTotals(db: KnexLike, from: string, to: string): Promise<{ visitors: number; buyers: number }> {
  try {
    const rows = rowsOf(
      await db.raw(
        `select count(distinct e.visitor_id)::int as visitors,
                (count(distinct e.visitor_id) filter (where e.type = 'purchase'))::int as buyers
           from visitor_event e
          where e.deleted_at is null
            and e.occurred_at >= (?::date)::timestamp at time zone ?
            and e.occurred_at < (?::date)::timestamp at time zone ?`,
        [from, BUSINESS_TZ, shiftDay(to, 1), BUSINESS_TZ]
      )
    )
    return { visitors: Number(rows[0]?.visitors ?? 0), buyers: Number(rows[0]?.buyers ?? 0) }
  } catch {
    // No visitor tables (module not migrated) reads as "no visitor data", never as an error on the dashboard.
    return { visitors: 0, buyers: 0 }
  }
}
