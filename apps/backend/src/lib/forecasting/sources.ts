import { QueryContext } from "@medusajs/framework/utils"
import { loadBrandNames, loadStoreContext, ORDER_FIELDS, type QueryLike } from "../recommendations/sources"
import type { RawOrder } from "../recommendations/types"
import { ABANDONED_CART_WINDOW_DAYS, HISTORY_WINDOW_DAYS, WAREHOUSE_NAME } from "./config"
import { DAY_MS } from "./engine"
import type { CartRow, CatalogProduct, InventoryRow } from "./types"

// Read-only loaders over Medusa's query graph. Nothing here writes to Medusa.

const PAGE = 500

export type { QueryLike }

async function paginate<T>(query: QueryLike, args: Record<string, unknown>): Promise<T[]> {
  const rows: T[] = []
  for (let skip = 0; ; skip += PAGE) {
    const { data } = await query.graph({
      ...args,
      pagination: { ...((args.pagination as object) ?? {}), skip, take: PAGE },
    })
    rows.push(...(data as T[]))
    if (data.length < PAGE) break
  }
  return rows
}

const PRODUCT_FIELDS = [
  "id",
  "title",
  "handle",
  "status",
  "created_at",
  "metadata",
  "categories.id",
  "categories.name",
  "categories.handle",
  "strain_profile.brands",
  "variants.id",
  "variants.title",
  "variants.sku",
  "variants.metadata",
  "variants.manage_inventory",
  "variants.calculated_price.calculated_amount",
  "variants.inventory_items.inventory_item_id",
  "variants.inventory_items.required_quantity",
]

/** Every product (drafts too: their old sales still resolve), with sizes, prices and inventory links. */
export async function loadCatalog(query: QueryLike): Promise<CatalogProduct[]> {
  const ctx = await loadStoreContext(query)
  return paginate<CatalogProduct>(query, {
    entity: "product",
    fields: PRODUCT_FIELDS,
    pagination: { order: { id: "ASC" } },
    ...(ctx.region_id
      ? {
          context: {
            variants: {
              calculated_price: QueryContext({ region_id: ctx.region_id, currency_code: ctx.currency_code }),
            },
          },
        }
      : {}),
  })
}

export async function loadWarehouseId(query: QueryLike): Promise<string | null> {
  const { data } = (await query.graph({ entity: "stock_location", fields: ["id", "name"] })) as {
    data: { id: string; name?: string | null }[]
  }
  return data.find((l) => l.name === WAREHOUSE_NAME)?.id ?? null
}

export async function loadInventory(query: QueryLike): Promise<InventoryRow[]> {
  return paginate<InventoryRow>(query, {
    entity: "inventory_item",
    fields: [
      "id",
      "sku",
      "title",
      "metadata",
      "location_levels.location_id",
      "location_levels.stocked_quantity",
      "location_levels.reserved_quantity",
      "location_levels.incoming_quantity",
    ],
    pagination: { order: { id: "ASC" } },
  })
}

/** Orders of the history window (plus a week), every status: paid filtering happens in the builder. */
export async function loadOrders(query: QueryLike, now: number): Promise<RawOrder[]> {
  const cutoff = new Date(now - (HISTORY_WINDOW_DAYS + 7) * DAY_MS)
  return paginate<RawOrder>(query, {
    entity: "order",
    fields: ORDER_FIELDS,
    filters: { created_at: { $gte: cutoff } },
    pagination: { order: { created_at: "ASC" } },
  })
}

/** Carts never completed and touched within the abandoned-cart window (ids, sizes and quantities only). */
export async function loadOpenCarts(query: QueryLike, now: number): Promise<CartRow[]> {
  const floor = new Date(now - ABANDONED_CART_WINDOW_DAYS * DAY_MS)
  return paginate<CartRow>(query, {
    entity: "cart",
    fields: ["id", "updated_at", "completed_at", "items.variant_id", "items.quantity"],
    filters: { completed_at: null, updated_at: { $gte: floor } },
    pagination: { order: { id: "ASC" } },
  })
}

/** Signed removal movements, including an undo, remain separate from paid demand. */
export async function loadRemovalMovements(query: QueryLike, now: number, locationId: string | null) {
  const movements = await paginate<{ inventory_item_id: string; stocked_before: number; stocked_after: number; created_at?: string | Date; reason: string; metadata?: Record<string, unknown> | null }>(query, {
    entity: "inventory_movement",
    fields: ["inventory_item_id", "stocked_before", "stocked_after", "created_at", "reason", "metadata"],
    filters: { reason: { $in: ["stock_removed", "restock_rollback"] }, created_at: { $gte: new Date(now - (HISTORY_WINDOW_DAYS + 7) * DAY_MS) }, ...(locationId ? { location_id: locationId } : {}) },
    pagination: { order: { id: "ASC" } },
  })
  return movements.filter((m) => m.reason === "stock_removed" || !!m.metadata?.removal_reason)
    .map((m) => ({ inventory_item_id: m.inventory_item_id, quantity: Number(m.stocked_before) - Number(m.stocked_after), ...(m.created_at ? { created_at: m.created_at } : {}) }))
}

export { loadBrandNames }
