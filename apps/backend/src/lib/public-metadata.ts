import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

/**
 * Store responses never carry staff-owned metadata. Only the keys the storefront reads are allowed through, wherever the
 * entity appears in a `/store/*` response this middleware is registered on (src/api/middlewares.ts):
 * - product and variant metadata (`low_stock_threshold`, `reorder_pack_size`, legacy `sale_price`, description hashes,
 *   `legacy_id` ... are dropped), including `items.variant(.product)` of carts and orders;
 * - category metadata (list, retrieve, `parent_category` / `category_children` trees and `categories` nested anywhere):
 *   the storefront reads `hero_image`, `hero_image_dimensions` (`{url, width, height}` of the picture in use), `highlight`, `brands`, `tiers` and `subcategories` (lib/data/catalog.ts,
 *   lib/util/product-detail.ts). Import data (`legacy_id`, `bases`, `benefits`, `denominations`, `units`,
 *   `strain_types`) and provenance keys (`hero_image_demo_store`) never leave the API;
 * - collection, tag and type metadata: nothing is read, so nothing is returned;
 * - product and variant image metadata: only `alt` (staff alt text); `alt_hash` and `alt_source` are dropped.
 * Line-item, cart and order metadata is not touched here. Adding a storefront read of another key means adding it to
 * these lists (and to the unit test).
 */
export const PUBLIC_PRODUCT_METADATA_KEYS = [
  "unit", "net_weight", "net_weight_unit", "pack_size", "product_type", "published_at", "product_photo_dimensions",
] as const
export const PUBLIC_VARIANT_METADATA_KEYS = ["denomination", "popular"] as const
export const PUBLIC_CATEGORY_METADATA_KEYS = [
  "hero_image", "hero_image_dimensions", "highlight", "brands", "tiers", "subcategories",
] as const
export const PUBLIC_IMAGE_METADATA_KEYS = ["alt"] as const

type Kind = "product" | "variant" | "category" | "collection" | "tag" | "type" | "image"
const ALLOWED: Record<Kind, readonly string[]> = {
  product: PUBLIC_PRODUCT_METADATA_KEYS,
  variant: PUBLIC_VARIANT_METADATA_KEYS,
  category: PUBLIC_CATEGORY_METADATA_KEYS,
  collection: [],
  tag: [],
  type: [],
  image: PUBLIC_IMAGE_METADATA_KEYS,
}
// Keys that name the entity wherever they appear (Medusa store response and relation names).
const KIND_OF_KEY: Record<string, Kind> = {
  product: "product", products: "product", variant: "variant", variants: "variant",
  product_category: "category", product_categories: "category", categories: "category",
  parent_category: "category", category_children: "category",
  collection: "collection", collections: "collection",
  product_tag: "tag", product_tags: "tag", product_type: "type", product_types: "type",
}
// Generic keys trusted only as a relation of a product or variant, so opaque cart, provider or session data that
// happens to use them is left alone.
const KIND_UNDER_PRODUCT: Record<string, Kind> = { type: "type", tags: "tag", images: "image" }

const has = (record: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(record, key)
function childKind(key: string, owner: Kind | undefined): Kind | undefined {
  if (has(KIND_OF_KEY, key)) return KIND_OF_KEY[key]
  if ((owner === "product" || owner === "variant") && has(KIND_UNDER_PRODUCT, key)) return KIND_UNDER_PRODUCT[key]
  return undefined
}

function walk(value: unknown, kind: Kind | undefined): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => walk(item, kind))
    return items.some((item, index) => item !== value[index]) ? items : value
  }
  if (!value || typeof value !== "object" || value instanceof Date) return value
  // Framework scalar objects (decimal values with toJSON) are left as they are.
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") return value
  const row = value as Record<string, unknown>
  let changed = false
  const entries = Object.entries(row).map(([key, item]) => {
    let next: unknown
    if (key === "metadata" && kind) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const source = item as Record<string, unknown>
        const kept = Object.fromEntries(Object.entries(source).filter(([name]) => ALLOWED[kind].includes(name)))
        next = Object.keys(kept).length === Object.keys(source).length ? item : kept
      } else next = item
    } else {
      next = walk(item, childKind(key, kind))
    }
    if (next !== item) changed = true
    return [key, next] as const
  })
  return changed ? Object.fromEntries(entries) : value
}

export const publicMetadataBody = (body: unknown): unknown => walk(body, undefined)

export function publicMetadataResponse(_req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const json = res.json.bind(res)
  res.json = (body) => json(publicMetadataBody(body))
  next()
}
