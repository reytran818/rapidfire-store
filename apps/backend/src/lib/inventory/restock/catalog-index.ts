import { type KnexLike, rowsOf } from "../ledger-store"
import type { CatalogIndex, IndexItem } from "./types"

// Loads the inventory items of the warehouse with the variants that consume
// them, in one query (no per-row lookups). With `options.productId` only the inventory items that feed a
// variant of that product are read (a per-product question does not build the whole catalog index).
export async function loadCatalogIndex(
  db: KnexLike,
  locationId: string,
  options: { productId?: string } = {}
): Promise<CatalogIndex> {
  const productFilter = options.productId
    ? `and ii.id in (select pvii2.inventory_item_id from product_variant_inventory_item pvii2
                       join product_variant v2 on v2.id = pvii2.variant_id and v2.deleted_at is null
                      where pvii2.deleted_at is null and v2.product_id = ?)`
    : ""
  const rows = rowsOf(
    await db.raw(
      `select ii.id as inventory_item_id, ii.sku, ii.title, ii.metadata ->> 'stock_unit' as stock_unit,
              il.stocked_quantity::float8 as stocked, il.reserved_quantity::float8 as reserved,
              v.id as variant_id, v.sku as variant_sku, v.title as variant_title,
              v.metadata ->> 'denomination' as denomination, pvii.required_quantity::float8 as required_quantity,
              p.id as product_id, p.handle as product_handle, p.title as product_title, p.status as product_status,
              p.metadata -> 'low_stock_threshold' as product_threshold, v.metadata -> 'low_stock_threshold' as variant_threshold,
              v.manage_inventory as manage_inventory
         from inventory_item ii
         left join inventory_level il on il.inventory_item_id = ii.id and il.location_id = ? and il.deleted_at is null
         left join product_variant_inventory_item pvii on pvii.inventory_item_id = ii.id and pvii.deleted_at is null
         left join product_variant v on v.id = pvii.variant_id and v.deleted_at is null
         left join product p on p.id = v.product_id and p.deleted_at is null
        where ii.deleted_at is null ${productFilter}`,
      options.productId ? [locationId, options.productId] : [locationId]
    )
  )
  const items = new Map<string, IndexItem>()
  for (const r of rows) {
    let item = items.get(r.inventory_item_id)
    if (!item) {
      item = {
        inventory_item_id: r.inventory_item_id,
        sku: r.sku ?? null,
        stock_unit: r.stock_unit === "half_gram" ? "half_gram" : null,
        title: r.title ?? null,
        stocked: r.stocked === null || r.stocked === undefined ? null : Number(r.stocked),
        reserved: r.reserved === null || r.reserved === undefined ? null : Number(r.reserved),
        variants: [],
      }
      items.set(item.inventory_item_id, item)
    }
    if (r.variant_id && r.product_id) {
      item.variants.push({
        variant_id: r.variant_id,
        variant_sku: r.variant_sku ?? null,
        variant_title: r.variant_title ?? null,
        denomination: r.denomination ?? null,
        required_quantity: Number(r.required_quantity ?? 1),
        product_id: r.product_id,
        product_handle: r.product_handle,
        product_title: r.product_title,
        product_status: r.product_status ?? null,
        product_threshold: r.product_threshold ?? null,
        variant_threshold: r.variant_threshold ?? null,
        manage_inventory: r.manage_inventory ?? true,
      })
    }
  }
  return { items: [...items.values()] }
}
