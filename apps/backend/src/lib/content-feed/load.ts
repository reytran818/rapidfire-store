import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { appliedCoaProductIds } from "../../api/admin/lab-data/helpers"
import { loadProducts } from "../../workflows/lab-data/load-products"
import { isCertificateBackedLab } from "../catalog-health/rules"
import { rowsOf, type KnexLike } from "../inventory/ledger-store"
import { loadCatalogIndex } from "../inventory/restock/catalog-index"
import { dbOf, pgArray, warehouseId } from "../inventory/settle"
import { buildContentItem, sizeAvailability, type ContentItem } from "./build"
import type { StockMovement } from "./new-since"

// Reads the facts for the content feed with the existing readers (the lab-data loader, the catalog index and the
// stock ledger). Read-only: it never writes. Only PUBLISHED products are listed, so a draft's copy never leaks into a post.

type CommerceRow = {
  id: string
  subtitle?: string | null
  description?: string | null
  images?: Array<{ url: string; metadata?: Record<string, unknown> | null }> | null
  variants?: Array<{ id: string; title?: string | null }> | null
  metadata?: Record<string, unknown> | null
  categories?: Array<{ name: string }> | null
  sales_channels?: Array<{ id: string }> | null
}

export type ContentFeedPage = { count: number; offset: number; limit: number; items: ContentItem[] }

export async function loadContentFeed(
  container: MedusaContainer,
  options: { handle?: string; productId?: string; offset: number; limit: number }
): Promise<ContentFeedPage> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const filters: Record<string, unknown> = { status: "published" }
  if (options.handle) filters.handle = options.handle
  if (options.productId) filters.id = options.productId
  const page = (await query.graph({
    entity: "product",
    fields: ["id"],
    filters,
    pagination: { skip: options.offset, take: options.limit, order: { handle: "ASC" } },
  })) as unknown as { data: Array<{ id: string }>; metadata?: { count?: number } }
  const ids = page.data.map((row) => row.id)
  const count = page.metadata?.count ?? ids.length
  if (ids.length === 0) return { count, offset: options.offset, limit: options.limit, items: [] }

  const commerce = (await query.graph({
    entity: "product",
    fields: ["id", "subtitle", "description", "metadata", "images.url", "images.metadata", "variants.id", "variants.title", "categories.name", "sales_channels.id"],
    filters: { id: ids },
  })) as unknown as { data: CommerceRow[] }
  const store = (await query.graph({
    entity: "store", fields: ["default_sales_channel_id"], pagination: { take: 1 },
  })) as unknown as { data: Array<{ default_sales_channel_id?: string | null }> }
  const channelId = store.data[0]?.default_sales_channel_id ?? null
  const extra = new Map(commerce.data.map((row) => [row.id, row]))
  const [loaded, applied] = await Promise.all([loadProducts(container, ids), appliedCoaProductIds(container, ids)])

  const db = dbOf(container) as KnexLike
  const locationId = await warehouseId(db)
  const availability = locationId ? sizeAvailability(await loadCatalogIndex(db, locationId)) : new Map()
  const { movements, ledgerStart } = locationId ? await loadMovements(db, locationId, ids) : { movements: new Map<string, StockMovement[]>(), ledgerStart: null }

  const byId = new Map(loaded.map((p) => [p.id, p]))
  const items: ContentItem[] = []
  for (const id of ids) {
    const p = byId.get(id)
    if (!p) continue
    const more = extra.get(id)
    const brands = Array.isArray(p.profile?.brands) ? (p.profile?.brands as unknown[]) : []
    items.push(
      buildContentItem({
        id: p.id,
        handle: p.handle,
        title: p.title,
        subtitle: more?.subtitle ?? null,
        description: more?.description ?? null,
        status: p.status,
        inStoreChannel: Boolean(channelId && more?.sales_channels?.some((c) => c.id === channelId)),
        thumbnail: p.thumbnail,
        created_at: p.created_at,
        metadata: more?.metadata ?? null,
        brand: brands.find((b): b is string => typeof b === "string" && b.trim() !== "") ?? null,
        categories: (more?.categories ?? []).map((c) => c.name).filter(Boolean),
        images: more?.images ?? [],
        variants: more?.variants ?? [],
        availability,
        lab: {
          state: p.state,
          meta: p.meta,
          coaBacked: isCertificateBackedLab({ ...p.state, ...p.meta }, applied.has(p.id)),
        },
        movements: movements.get(p.id) ?? [],
        ledgerStart,
      })
    )
  }
  return { count, offset: options.offset, limit: options.limit, items }
}

/** The stock ledger rows of the given products' inventory items at the warehouse, and when the ledger began. */
async function loadMovements(
  db: KnexLike,
  locationId: string,
  productIds: string[]
): Promise<{ movements: Map<string, StockMovement[]>; ledgerStart: string | null }> {
  const [start] = rowsOf(await db.raw(`select min(created_at) as first from inventory_movement`))
  const rows = rowsOf(
    await db.raw(
      `select v.product_id, m.inventory_item_id, m.reason, m.stocked_before::float8 as stocked_before,
              m.reserved_before::float8 as reserved_before, m.stocked_after::float8 as stocked_after,
              m.reserved_after::float8 as reserved_after, m.created_at
         from inventory_movement m
         join (select distinct pvii.inventory_item_id, v.product_id
                 from product_variant_inventory_item pvii
                 join product_variant v on v.id = pvii.variant_id and v.deleted_at is null
                where pvii.deleted_at is null and v.product_id = any(?::text[])) v
           on v.inventory_item_id = m.inventory_item_id
        where m.location_id = ?
        order by m.created_at asc, m.id asc`,
      [pgArray(productIds), locationId]
    )
  )
  const movements = new Map<string, StockMovement[]>()
  for (const r of rows) {
    const list = movements.get(r.product_id) ?? []
    list.push({
      inventory_item_id: r.inventory_item_id,
      reason: r.reason,
      stocked_before: Number(r.stocked_before),
      reserved_before: Number(r.reserved_before),
      stocked_after: Number(r.stocked_after),
      reserved_after: Number(r.reserved_after),
      created_at: new Date(r.created_at).toISOString(),
    })
    movements.set(r.product_id, list)
  }
  return { movements, ledgerStart: start?.first ? new Date(start.first).toISOString() : null }
}
