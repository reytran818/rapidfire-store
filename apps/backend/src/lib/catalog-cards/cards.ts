import { publicLabView } from "../lab-data/public-view"
import { PUBLIC_PRODUCT_METADATA_KEYS, PUBLIC_VARIANT_METADATA_KEYS } from "../public-metadata"

/**
 * The facts a catalog card (and the listing filters built from it) reads, for every product of a listing in one
 * response (GET /store/catalog-cards). Pure: no Medusa, no database.
 *
 * Same public rules as the store product routes: product metadata is cut to the public allow-list
 * (lib/public-metadata.ts), the strain profile goes through the shopper lab view (lib/lab-data/public-view.ts: lab
 * numbers only when certified) and is then cut to the fields a card reads, and stock is the whole-line availability
 * the store product route hydrates (null when unknown). Variant metadata is cut to the public variant allow-list
 * (`denomination`, `popular`): the card labels a size from it and puts the popular bolt on the size staff flagged
 * (lane cards-popular-size-bolt, 2026-12-13; before, cards never saw it and the bolt always sat on the first size).
 * Category metadata is not sent: the storefront already has every category's public metadata from /store/product-categories.
 */
export const CARD_STRAIN_FIELDS = [
  "strain_type", "lineage", "tier", "subcategory", "brands", "effects", "effects_source", "featured", "lab_certified",
  "potency_unit", "thc_percentage", "cbd_percentage", "total_cannabinoids_percentage",
  "thc_mg_per_unit", "cbd_mg_per_unit", "thc_mg_total", "cbd_mg_total",
] as const

export type CardSource = {
  id: string
  handle: string
  title: string
  thumbnail?: string | null
  created_at?: string | Date | null
  metadata?: Record<string, unknown> | null
  categories?: { id: string; handle: string; name: string }[] | null
  strain_profile?: Record<string, unknown> | null
  variants?: {
    id: string
    title?: string | null
    manage_inventory?: boolean | null
    allow_backorder?: boolean | null
    metadata?: Record<string, unknown> | null
    calculated_price?: { calculated_amount?: number | null; original_amount?: number | null } | null
  }[] | null
}

export type CardVariant = {
  id: string
  title: string | null
  manage_inventory: boolean
  allow_backorder: boolean
  inventory_quantity: number | null
  calculated_price: { calculated_amount: number | null; original_amount: number | null } | null
  /** Only the public variant keys (PUBLIC_VARIANT_METADATA_KEYS); `{}` when the size has none. */
  metadata: Record<string, unknown>
}

export type CardProduct = {
  id: string
  handle: string
  title: string
  thumbnail: string | null
  created_at: string | null
  metadata: Record<string, unknown>
  categories: { id: string; handle: string; name: string }[]
  strain_profile: Record<string, unknown> | null
  variants: CardVariant[]
}

const pick = (source: Record<string, unknown> | null | undefined, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(source ?? {}).filter(([key]) => keys.includes(key)))

const amount = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : value == null ? NaN : Number(value)
  return Number.isFinite(n) ? n : null
}

export function toCard(product: CardSource, availability: Record<string, number | null | undefined>): CardProduct {
  const view = publicLabView(product.strain_profile ?? null)
  return {
    id: product.id,
    handle: product.handle,
    title: product.title,
    thumbnail: product.thumbnail ?? null,
    created_at: product.created_at instanceof Date
      ? product.created_at.toISOString() : product.created_at ? String(product.created_at) : null,
    metadata: pick(product.metadata, PUBLIC_PRODUCT_METADATA_KEYS),
    categories: (product.categories ?? []).flatMap((c) => (c?.id ? [{ id: c.id, handle: c.handle, name: c.name }] : [])),
    strain_profile: view ? pick(view, CARD_STRAIN_FIELDS) : null,
    variants: (product.variants ?? []).map((v) => {
      const price = v.calculated_price
      return {
        id: v.id,
        title: v.title ?? null,
        manage_inventory: Boolean(v.manage_inventory),
        allow_backorder: Boolean(v.allow_backorder),
        inventory_quantity: v.manage_inventory ? availability[v.id] ?? null : null,
        calculated_price: price
          ? { calculated_amount: amount(price.calculated_amount), original_amount: amount(price.original_amount) }
          : null,
        metadata: pick(v.metadata, PUBLIC_VARIANT_METADATA_KEYS),
      }
    }),
  }
}
