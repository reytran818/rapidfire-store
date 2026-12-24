import { readAllPages } from "../../lib/catalog-health/paging"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { ProductRecord } from "../../lib/lab-data/match"
import { profileToMeta, profileToState } from "../../lib/lab-data/profile"
import { availableTotal, photoStateOf, type PhotoState } from "../../lib/lab-data/product-row"
import { findWarehouse } from "../../lib/store-bootstrap"

export const PRODUCT_FIELDS = [
  "id",
  "handle",
  "title",
  "thumbnail",
  "status",
  "created_at",
  "metadata",
  "categories.id",
  "categories.name",
  "categories.handle",
  "variants.sku",
  "variants.inventory_items.inventory.id",
  "variants.inventory_items.inventory.location_levels.location_id",
  "variants.inventory_items.inventory.location_levels.stocked_quantity",
  "variants.inventory_items.inventory.location_levels.reserved_quantity",
  "strain_profile.*",
]

const COMMERCE_FIELDS = ["description", "sales_channels.id", "variants.id", "variants.title", "variants.manage_inventory"]

type CommerceData = {
  description: string | null
  /** Sales channels the product is listed in. */
  sales_channel_ids: string[]
  images: Array<{ url: string; metadata?: Record<string, unknown> | null }>
  variants: Array<{ id: string; title: string; manage_inventory?: boolean | null }>
}

type RawProduct = {
  id: string
  handle: string
  title: string
  thumbnail?: string | null
  status?: string
  created_at?: string | Date | null
  metadata?: Record<string, unknown> | null
  description?: string | null
  sales_channels?: Array<{ id: string }> | null
  categories?: Array<{ id: string; name: string; handle?: string }> | null
  images?: CommerceData["images"] | null
  variants?: Array<Partial<CommerceData["variants"][number]> & { sku?: string | null; inventory_items?: Parameters<typeof availableTotal>[0][number]["inventory_items"] }> | null
  strain_profile?: Record<string, unknown> | null
}

export type LoadedProduct = ProductRecord & {
  thumbnail: string | null
  status: string | null
  /** ISO time the product was created. */
  created_at: string | null
  /** Units available at the Rapidfire Warehouse, summed once per inventory item; null when stock is not tracked or no warehouse exists. */
  available_total: number | null
  photo_state: PhotoState
  category_ids: string[]
  category_handles: string[]
  profile: Record<string, unknown> | null
  /** Requested only by catalog health; never part of the serialised lab-data row. */
  commerce?: CommerceData
}

/** `warehouseId` is the Rapidfire Warehouse; without one, available stock is unknown (null), never a sum over every location. */
export function toProductRecord(raw: RawProduct, warehouseId: string | null): LoadedProduct {
  const profile = raw.strain_profile && raw.strain_profile.id ? raw.strain_profile : null
  const legacy =
    (raw.metadata?.legacy_id as string | undefined) ??
    (profile?.legacy_id as string | undefined) ??
    null
  return {
    id: raw.id,
    handle: raw.handle,
    title: raw.title,
    legacy_id: legacy ? String(legacy) : null,
    skus: (raw.variants ?? []).map((v) => v.sku).filter((s): s is string => !!s),
    categories: (raw.categories ?? []).map((c) => c.name),
    category_ids: (raw.categories ?? []).map((c) => c.id),
    category_handles: (raw.categories ?? []).map((c) => c.handle ?? ""),
    product_type:
      typeof raw.metadata?.product_type === "string"
        ? (raw.metadata.product_type as string)
        : null,
    profile_id: profile ? String(profile.id) : null,
    state: profileToState(profile),
    meta: profileToMeta(profile),
    thumbnail: raw.thumbnail ?? null,
    status: raw.status ?? null,
    created_at: raw.created_at ? new Date(raw.created_at).toISOString() : null,
    available_total: warehouseId ? availableTotal(raw.variants ?? [], warehouseId) : null,
    photo_state: photoStateOf({ thumbnail: raw.thumbnail ?? null, metadata: raw.metadata }),
    profile,
  }
}

// Loads products with their lab profile. With no ids it loads the whole
// catalog (a few hundred products), which is what matching by handle, legacy_id
// and SKU needs. `options.handle` loads only the product with that handle.
export async function loadProducts(
  container: MedusaContainer,
  ids?: string[],
  options: { handle?: string; inventory?: boolean; commerce?: boolean } = {}
): Promise<LoadedProduct[]> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const summary = options.inventory === false
  const fields = [...new Set([
    ...(summary ? PRODUCT_FIELDS.filter((field) => !field.startsWith("variants.inventory_items") && !field.startsWith("categories.")) : PRODUCT_FIELDS),
    ...(options.commerce ? COMMERCE_FIELDS : []),
  ])]
  const filters = { ...(ids ? { id: ids } : {}), ...(options.handle ? { handle: options.handle } : {}) }
  const [data, warehouse] = await Promise.all([
    readAllPages(async (skip, take) => {
      const res = await query.graph({ entity: "product", fields, filters, pagination: { skip, take, order: { id: "ASC" } } })
      return res.data as RawProduct[]
    }),
    summary ? Promise.resolve(undefined) : findWarehouse(container),
  ])
  const warehouseId = warehouse?.id ?? null
  const images = new Map<string, CommerceData["images"]>()
  const recordOf = (raw: RawProduct): LoadedProduct => {
    const record = toProductRecord(raw, warehouseId)
    return options.commerce ? { ...record, commerce: {
      description: raw.description ?? null,
      sales_channel_ids: (raw.sales_channels ?? []).map((c) => c.id),
      images: images.get(raw.id) ?? [],
      // COMMERCE_FIELDS explicitly selects every required commerce variant field.
      variants: (raw.variants ?? []) as CommerceData["variants"],
    } } : record
  }
  if (!summary && !options.commerce) return data.map(recordOf)
  // Category roots are few; product roots are many. Starting at categories avoids serializing the same
  // shared membership graph once per product, and reads only membership IDs besides the category facts.
  type CategoryRow = { id: string; name: string; handle?: string; products?: Array<{ id: string }> }
  type ImageRow = CommerceData["images"][number] & { product_id: string }
  const productIds = data.map((raw) => raw.id)
  const [categoryRows, imageRows] = await Promise.all([
    summary && data.length ? readAllPages(async (skip, take) => {
      const { data: rows } = await query.graph({
        entity: "product_category",
        fields: ["id", "name", "handle", "products.id"],
        filters: { products: { id: productIds } },
        pagination: { skip, take, order: { id: "ASC" } },
      })
      return rows as CategoryRow[]
    }) : [],
    // Images have a scalar product FK. Reading image roots avoids serializing every product's image graph.
    options.commerce && data.length ? readAllPages(async (skip, take) => {
      const { data: rows } = await query.graph({
        entity: "product_image",
        fields: ["id", "product_id", "url", "metadata"],
        filters: { product_id: productIds },
        pagination: { skip, take, order: { id: "ASC" } },
      })
      return rows as ImageRow[]
    }) : [],
  ])
  for (const image of imageRows) {
    const rows = images.get(image.product_id) ?? []
    rows.push({ url: image.url, metadata: image.metadata })
    images.set(image.product_id, rows)
  }
  if (!summary) return data.map(recordOf)
  const categories = new Map(data.map((raw) => [raw.id, [] as NonNullable<RawProduct["categories"]>]))
  for (const category of categoryRows) {
    for (const product of category.products ?? []) {
      categories.get(product.id)?.push({ id: category.id, name: category.name, handle: category.handle })
    }
  }
  return data.map((raw) => recordOf({ ...raw, categories: categories.get(raw.id) ?? [] }))
}

// Summary filters need lab facts, categories and SKUs, but not the deep inventory graph. Hydrate only the
// selected page, in one batch, keeping summary records untouched and availability fresh at the warehouse.
export async function loadProductStock(container: MedusaContainer, products: LoadedProduct[]): Promise<LoadedProduct[]> {
  if (!products.length) return []
  const warehouse = await findWarehouse(container)
  if (!warehouse) return products.map((product) => ({ ...product, available_total: null }))
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: ["id", ...PRODUCT_FIELDS.filter((field) => field.startsWith("variants.inventory_items"))],
    filters: { id: products.map((product) => product.id) },
    pagination: { take: products.length },
  })
  const totals = new Map((data as RawProduct[]).map((raw) => [raw.id, availableTotal(raw.variants ?? [], warehouse.id)]))
  return products.map((product) => ({ ...product, available_total: totals.get(product.id) ?? null }))
}
