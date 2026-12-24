// Read-only facts the lab-data admin row shows next to a product (the calendar and the product widget).
// Pure: no Medusa, no database.

export type PhotoState = "cutout" | "original" | "none"

type PhotoProduct = {
  thumbnail: string | null
  metadata: Record<string, unknown> | null | undefined
}

const isDimensionRecord = (entry: unknown): entry is { url: string } => {
  if (!entry || typeof entry !== "object") return false
  const e = entry as { url?: unknown; width?: unknown; height?: unknown }
  return (
    typeof e.url === "string" &&
    Number.isSafeInteger(e.width) && (e.width as number) > 0 &&
    Number.isSafeInteger(e.height) && (e.height as number) > 0
  )
}

/**
 * `cutout` when the studio script recorded a cut-out for the product and its `product_photo_dimensions` names
 * the URL in use (the current thumbnail), `original` when the product has a photo that is not a recorded
 * cut-out (including a cut-out record for an earlier photo), `none` otherwise.
 */
export function photoStateOf(product: PhotoProduct): PhotoState {
  const dims = product.metadata?.product_photo_dimensions
  const thumbnail = product.thumbnail
  if (thumbnail && Array.isArray(dims) && dims.some((d) => isDimensionRecord(d) && d.url === thumbnail)) {
    return "cutout"
  }
  return thumbnail ? "original" : "none"
}

type LevelLike = {
  location_id?: string | null
  stocked_quantity?: number | string | null
  reserved_quantity?: number | string | null
}
type VariantLike = {
  inventory_items?: Array<{ inventory?: { id?: string; location_levels?: LevelLike[] | null } | null } | null> | null
}

const num = (v: number | string | null | undefined) => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? n : 0
}

/** The stock levels held at one location (the warehouse). Other locations never count as sellable here. */
export function atWarehouse<T extends { location_id?: string | null }>(levels: T[] | null | undefined, warehouseId: string): T[] {
  return (levels ?? []).filter((level) => level.location_id === warehouseId)
}

/**
 * Units available at the warehouse (stocked minus reserved, never below 0 per level) summed once per DISTINCT
 * inventory item: a shared pool is one item behind many sizes. Null when no variant is linked to an inventory
 * item (stock not tracked). Units are each item's own units (half-grams for a weight pool), so this is a count,
 * not grams.
 */
export function availableTotal(variants: VariantLike[], warehouseId: string): number | null {
  const items = new Map<string, LevelLike[]>()
  for (const variant of variants) {
    for (const link of variant.inventory_items ?? []) {
      const inventory = link?.inventory
      if (!inventory?.id) continue
      if (!items.has(inventory.id)) items.set(inventory.id, inventory.location_levels ?? [])
    }
  }
  if (items.size === 0) return null
  let total = 0
  for (const levels of items.values()) {
    for (const level of atWarehouse(levels, warehouseId)) {
      total += Math.max(0, num(level.stocked_quantity) - num(level.reserved_quantity))
    }
  }
  return total
}
