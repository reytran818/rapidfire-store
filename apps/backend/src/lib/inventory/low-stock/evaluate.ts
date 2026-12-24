import { DEFAULT_SETTINGS } from "../../forecasting/config"
import type { CatalogIndex, IndexItem, IndexVariant } from "../restock/types"

// Which inventory items are at or below their low-stock threshold. Pure.
// Unit: the inventory item at the warehouse (what is bought). A shared pool is
// one item: grams for half-gram pools, smallest-size units for pack pools.

export const DEFAULT_LOW_STOCK_THRESHOLD = DEFAULT_SETTINGS.default_low_stock_threshold

/** Metadata threshold: whole pack units, or exact half-gram steps in grams. */
export function parseThreshold(value: unknown, halfGram = false): number | null {
  if (value === null || value === undefined || value === "") return null
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : Number.NaN
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return null
  return halfGram ? Math.floor(n * 2) / 2 : Math.floor(n)
}

export type ThresholdSource = "variant" | "product" | "default"

/**
 * Variant setting wins over the product's, which wins over the store default.
 * A shared pool has several variants: the largest variant setting applies (the
 * most cautious one), else the product's.
 */
export function resolveThreshold(item: IndexItem, defaultThreshold: number): { threshold: number; source: ThresholdSource } {
  const variantValues = item.variants.map((v) => parseThreshold(v.variant_threshold, item.stock_unit === "half_gram")).filter((n): n is number => n !== null)
  if (variantValues.length > 0) return { threshold: Math.max(...variantValues), source: "variant" }
  const productValues = item.variants.map((v) => parseThreshold(v.product_threshold, item.stock_unit === "half_gram")).filter((n): n is number => n !== null)
  if (productValues.length > 0) return { threshold: Math.max(...productValues), source: "product" }
  return { threshold: defaultThreshold, source: "default" }
}

// no_stock_level: published and managed, but the warehouse has no level for the item. Unknown, not "out".
export type StockState = "out" | "low" | "ok" | "no_stock_level"

/** How many of one size can be bought right now from the pool (whole units, never negative). */
export type SizeStock = {
  variant_id: string
  title: string | null
  /** Pool units one unit of this size consumes (half-grams for weight pools, smallest-size packs otherwise). */
  required_quantity: number
  /** floor(available / required_quantity); null when there is no stock level or stock is not managed. */
  purchasable_units: number | null
}

export type StockRow = {
  inventory_item_id: string
  sku: string | null
  label: string
  product_id: string | null
  product_handle: string | null
  stocked: number
  reserved: number
  available: number
  threshold: number
  /** The displayed product's fallback, independently of the effective variant override. */
  product_threshold?: number | null
  threshold_source: ThresholdSource
  state: StockState
  is_pool: boolean
  unit: string
  stock_unit?: "half_gram" | null
  /** One entry per size that draws on this item, with the whole units that can be sold now. */
  sizes: SizeStock[]
}

/**
 * Whole units of a size that the pool can supply. `rawAvailable` is in the item's own units (half-grams for
 * weight pools: NOT the gram figure shown to staff), `required` is the variant's required_quantity.
 */
export function purchasableUnits(rawAvailable: number, required: number): number {
  if (!Number.isFinite(rawAvailable) || !Number.isFinite(required) || required <= 0 || rawAvailable <= 0) return 0
  return Math.floor(rawAvailable / required + 1e-9)
}

export function stateOf(available: number, threshold: number): StockState {
  if (available <= 0) return "out"
  return available <= threshold ? "low" : "ok"
}

/**
 * One row per inventory item of a published product that manages inventory. An item with no stock level at the
 * warehouse gets state `no_stock_level` (never silently skipped, so "all clear" cannot hide it). Items with no
 * variant, a draft/archived product, or no managed inventory are left out (nothing to alert about).
 */
export function evaluateStock(index: CatalogIndex, defaultThreshold: number = DEFAULT_LOW_STOCK_THRESHOLD): StockRow[] {
  const rows: StockRow[] = []
  for (const item of index.items) {
    if (item.variants.length === 0) continue
    const live = item.variants.filter((v) => v.product_status === "published" && v.manage_inventory !== false)
    if (live.length === 0) continue
    const row = buildRow(item, live, defaultThreshold)
    rows.push(item.stocked === null ? { ...row, state: "no_stock_level" } : row)
  }
  return rows
}

function buildRow(item: IndexItem, live: IndexVariant[], defaultThreshold: number): StockRow {
  const first = live[0]
  const pooled = item.variants.length > 1
  const divisor = item.stock_unit === "half_gram" ? 2 : 1
  const rawStocked = item.stocked ?? 0
  const rawAvailable = rawStocked - (item.reserved ?? 0)
  const stocked = rawStocked / divisor
  const reserved = (item.reserved ?? 0) / divisor
  const available = stocked - reserved
  const { threshold, source } = resolveThreshold({ ...item, variants: live }, defaultThreshold)
  return {
    inventory_item_id: item.inventory_item_id,
    sku: item.sku,
    label: pooled ? `${first.product_title} (shared stock)` : `${first.product_title}${first.variant_title ? ` - ${first.variant_title}` : ""}`,
    product_id: first.product_id,
    product_handle: first.product_handle,
    stocked,
    stock_unit: item.stock_unit,
    reserved,
    available,
    threshold,
    product_threshold: parseThreshold(first.product_threshold, item.stock_unit === "half_gram"),
    threshold_source: source,
    state: stateOf(available, threshold),
    is_pool: pooled,
    unit: item.stock_unit === "half_gram" ? "g" : pooled ? "smallest size" : "unit",
    sizes: live.map((v) => ({
      variant_id: v.variant_id,
      title: v.variant_title,
      required_quantity: v.required_quantity,
      purchasable_units: item.stocked === null ? null : purchasableUnits(rawAvailable, v.required_quantity),
    })),
  }
}

/**
 * Everything a product question needs, including what evaluateStock leaves out, each with an explicit state:
 *  - no_stock_level: published and managed, but no stock level at the warehouse (unknown, not "out");
 *  - not_managed: the variant does not manage inventory (stock is not tracked, so no count is claimed);
 *  - not_listed: the product is not published (draft or archived).
 * Counted states (out, low, ok) are exactly evaluateStock's rows. Only the items that feed this product's variants.
 */
export type ProductStockState = StockState | "not_managed" | "not_listed"
export type ProductStockRow = Omit<StockRow, "state"> & { state: ProductStockState }

/**
 * One answer per size. A variant can draw on several inventory items (a kit built in the admin), and then every one of
 * its item rows lists it. The units that can be bought are limited by the scarcest component: 0 if any component
 * cannot supply one, else unknown (null) if any component's count is unknown, else the smallest count.
 */
export function variantPurchasable(rows: ReadonlyArray<Pick<ProductStockRow, "sizes">>): Map<string, number | null> {
  const out = new Map<string, number | null>()
  for (const row of rows) {
    for (const size of row.sizes) {
      const have = out.has(size.variant_id)
      const prev = out.get(size.variant_id) ?? null
      const next = size.purchasable_units
      if (!have) out.set(size.variant_id, next)
      else if (prev === 0 || next === 0) out.set(size.variant_id, 0)
      else if (prev === null || next === null) out.set(size.variant_id, null)
      else out.set(size.variant_id, Math.min(prev, next))
    }
  }
  return out
}

export function evaluateProductStock(
  index: CatalogIndex,
  productId: string,
  defaultThreshold: number = DEFAULT_LOW_STOCK_THRESHOLD
): ProductStockRow[] {
  const rows = evaluateProductItems(index, productId, defaultThreshold)
  const answers = variantPurchasable(rows)
  return rows.map((row) => ({ ...row, sizes: row.sizes.map((size) => ({ ...size, purchasable_units: answers.get(size.variant_id) ?? null })) }))
}

function evaluateProductItems(index: CatalogIndex, productId: string, defaultThreshold: number): ProductStockRow[] {
  const rows: ProductStockRow[] = []
  for (const item of index.items) {
    const mine = item.variants.filter((v) => v.product_id === productId)
    if (mine.length === 0) continue
    const live = mine.filter((v) => v.product_status === "published" && v.manage_inventory !== false)
    if (live.length > 0 && item.stocked !== null) {
      rows.push(buildRow(item, live, defaultThreshold))
      continue
    }
    const first = mine[0]
    const state: ProductStockState =
      live.length > 0 ? "no_stock_level" : mine.some((v) => v.product_status !== "published") ? "not_listed" : "not_managed"
    const base = buildRow({ ...item, stocked: item.stocked }, live.length > 0 ? live : mine, defaultThreshold)
    rows.push({
      ...base,
      state,
      label: base.label || first.product_title,
      // No count is claimed unless a managed, published item has a level; an unlisted product cannot be bought at all.
      sizes: base.sizes.map((size) => ({ ...size, purchasable_units: state === "not_listed" ? 0 : null })),
    })
  }
  return rows
}

export function sortByUrgency(rows: StockRow[]): StockRow[] {
  const rank: Record<StockState, number> = { out: 0, no_stock_level: 1, low: 2, ok: 3 }
  return [...rows].sort((a, b) => rank[a.state] - rank[b.state] || a.available - b.available || a.label.localeCompare(b.label))
}

export function countStates(rows: StockRow[]) {
  return {
    out: rows.filter((r) => r.state === "out").length,
    low: rows.filter((r) => r.state === "low").length,
    ok: rows.filter((r) => r.state === "ok").length,
    no_stock_level: rows.filter((r) => r.state === "no_stock_level").length,
  }
}
