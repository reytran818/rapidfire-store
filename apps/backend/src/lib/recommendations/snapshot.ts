import { ORDER_WINDOW_DAYS } from "./config"
import { computeCoOccurrence, PairingOrder } from "./cooccurrence"
import {
  cleanTier,
  compareStrings,
  normalizeStrain,
  prettifySlug,
  toNumber,
  toTime,
} from "./normalize"
import { buyerKey, isVerifiedPaidOrder, resolveOrderLines } from "./orders"
import type {
  RawOrder,
  Snapshot,
  SnapshotProduct,
  SnapshotVariant,
} from "./types"

/** Shape of a product row as read from the Medusa query layer. */
export type CatalogRow = {
  id: string
  handle: string
  title: string
  thumbnail?: string | null
  metadata?: Record<string, unknown> | null
  categories?: { id: string; name?: string | null; handle?: string | null }[] | null
  sales_channels?: { id: string }[] | null
  strain_profile?: {
    strain_type?: string | null
    tier?: string | null
    brands?: string[] | null
    featured?: boolean | null
    rating?: number | null
  } | null
  variants?:
    | {
        id: string
        title?: string | null
        metadata?: Record<string, unknown> | null
        manage_inventory?: boolean | null
        allow_backorder?: boolean | null
        calculated_price?: { calculated_amount?: number | null } | null
      }[]
    | null
}

export type BuildInput = {
  now: number
  products: CatalogRow[]
  orders: RawOrder[]
  /** variant id to available quantity (null when untracked or unknown). */
  availability: Record<string, number | null | undefined>
  /** Brand slug to display name (from category metadata); slugs fall back to a prettified slug. */
  brandNames?: Record<string, string>
  currency_code: string
  region_id: string | null
  sales_channel_id: string | null
}

/** Stock-confirmed recommendations require positive physical availability, even when backorders are purchasable. */
export function isVariantInStock(
  variant: { manage_inventory?: boolean | null; allow_backorder?: boolean | null },
  available: number | null | undefined
): boolean {
  if (!variant.manage_inventory) return true
  return typeof available === "number" && Number.isFinite(available) && available > 0
}

export function buildProduct(
  row: CatalogRow,
  availability: BuildInput["availability"],
  brandNames: Record<string, string>
): SnapshotProduct {
  const unitRaw = row.metadata?.unit
  const variants: SnapshotVariant[] = (row.variants ?? [])
    .map((v) => ({
      id: v.id,
      title: v.title ?? "",
      denomination: toNumber(v.metadata?.denomination),
      price: toNumber(v.calculated_price?.calculated_amount),
      in_stock: isVariantInStock(v, availability[v.id]),
    }))
    .sort(
      (a, b) =>
        (a.denomination ?? Number.MAX_SAFE_INTEGER) - (b.denomination ?? Number.MAX_SAFE_INTEGER) ||
        compareStrings(a.title, b.title)
    )

  const inStockPrices = variants.filter((v) => v.in_stock && v.price !== null).map((v) => v.price as number)
  const allPrices = variants.filter((v) => v.price !== null).map((v) => v.price as number)
  const prices = inStockPrices.length ? inStockPrices : allPrices

  const profile = row.strain_profile ?? null
  const brandSlug = (profile?.brands ?? []).filter(Boolean)[0] ?? null
  const category =
    [...(row.categories ?? [])].sort((a, b) => compareStrings(a.handle ?? "", b.handle ?? ""))[0] ?? null

  return {
    id: row.id,
    handle: row.handle,
    title: row.title,
    thumbnail: row.thumbnail ?? null,
    unit: typeof unitRaw === "string" && unitRaw ? unitRaw : null,
    brand: brandSlug ? brandNames[brandSlug] ?? prettifySlug(brandSlug) : null,
    brand_slug: brandSlug,
    strain_type: normalizeStrain(profile?.strain_type),
    tier: cleanTier(profile?.tier),
    category_id: category?.id ?? null,
    category_handle: category?.handle ?? null,
    category_name: category?.name ?? null,
    from_price: prices.length ? Math.min(...prices) : null,
    in_stock: variants.some((v) => v.in_stock),
    featured: !!profile?.featured,
    rating: toNumber(profile?.rating),
    variants,
  }
}

/**
 * Builds the whole recommendation snapshot: a catalog index of published
 * products, popularity and item-to-item co-occurrence from PAID orders (native
 * and imported legacy orders alike; unpaid and cancelled-before-payment
 * orders never count). Pure: all data comes in through `input`.
 */
export function buildSnapshot(input: BuildInput): Snapshot {
  const brandNames = input.brandNames ?? {}
  const products: Record<string, SnapshotProduct> = {}
  const legacyIds: Record<string, string> = {}

  for (const row of input.products) {
    if (
      input.sales_channel_id &&
      row.sales_channels &&
      row.sales_channels.length > 0 &&
      !row.sales_channels.some((sc) => sc.id === input.sales_channel_id)
    ) {
      continue
    }
    products[row.id] = buildProduct(row, input.availability, brandNames)
    const legacyId = row.metadata?.legacy_id
    if (typeof legacyId === "string" && legacyId) legacyIds[legacyId] = row.id
  }

  const catalog = { products, legacy_ids: legacyIds }
  const cutoff = input.now - ORDER_WINDOW_DAYS * 86_400_000
  const pairing: PairingOrder[] = []
  for (const order of input.orders) {
    if (order.status === "draft" || !isVerifiedPaidOrder(order)) continue
    const created = toTime(order.created_at)
    if (created && created < cutoff) continue
    const ids = new Set<string>()
    for (const line of resolveOrderLines(order, catalog)) {
      if (products[line.product_id]) ids.add(line.product_id)
    }
    if (ids.size > 0) pairing.push({ buyer: buyerKey(order), products: Array.from(ids) })
  }

  const { co, popularity } = computeCoOccurrence(pairing)
  return {
    version: 2,
    built_at: new Date(input.now).toISOString(),
    currency_code: input.currency_code,
    region_id: input.region_id,
    sales_channel_id: input.sales_channel_id,
    products,
    legacy_ids: legacyIds,
    popularity,
    paid_order_count: pairing.length,
    co,
  }
}
