import { DealConfig, DealVariation, bundleAmount } from "./config"

// Which products and sizes can fill a deal, and how many of a strain one bundle may hold.
// Pure: the container-facing loaders (catalog.ts) feed it plain rows.

export type CatalogVariant = {
  id: string
  title?: string | null
  denomination: number | null
  /** Price in cents for one of this variant (the calculated, sale-aware price), or null. */
  price_cents: number | null
  /** Regular price in cents when on sale (strike-through), else null. */
  original_cents?: number | null
  /** Units available; null = unknown. Only explicit unmanaged/backorder flags bypass stock checks. */
  available: number | null
  manage_inventory?: boolean
  allow_backorder?: boolean
}

export type CatalogProduct = {
  id: string
  handle: string
  title: string
  thumbnail?: string | null
  brands?: string[]
  category_handles: string[]
  variants: CatalogVariant[]
}

const STANDARD_TITLE = /^\s*\d+(?:\.\d+)?\s*(?:oz|g|units?)\s*$/i

function sameDenomination(a: number | null, b: number): boolean {
  return a !== null && Math.abs(a - b) < 1e-6
}

/**
 * The variant of a product that is exactly `denomination`. Legacy imports have odd variants
 * ("11g jar" carrying denomination 1), so a plainly titled size ("1oz", "3g", "5 units") wins a tie.
 */
export function pickVariantForDenomination(variants: CatalogVariant[], denomination: number): CatalogVariant | null {
  const matches = variants.filter((v) => sameDenomination(v.denomination, denomination) && v.price_cents && v.price_cents > 0)
  if (!matches.length) {
    return null
  }
  return matches.find((v) => STANDARD_TITLE.test(v.title ?? "")) ?? matches[0]
}

export function variantInStock(v: CatalogVariant): boolean {
  if (v.allow_backorder) {
    return true
  }
  if (v.manage_inventory === false) {
    return true
  }
  return v.available !== null && v.available > 0
}

/** Products whose category and size qualify for a deal variation, with the in-stock size variant picked. */
export function eligibleForVariation(
  deal: Pick<DealConfig, "category_handles" | "excluded">,
  variation: DealVariation,
  products: CatalogProduct[]
): Array<{ product: CatalogProduct; size: CatalogVariant; category_handle: string }> {
  const handles = variation.category_handle ? [variation.category_handle] : deal.category_handles
  const out: Array<{ product: CatalogProduct; size: CatalogVariant; category_handle: string }> = []
  for (const product of products) {
    const category = product.category_handles.find((h) => handles.includes(h))
    if (!category) {
      continue
    }
    const excludedBrands = (deal.excluded?.brands ?? []).map((b) => b.toLowerCase())
    if (excludedBrands.length && (product.brands ?? []).some((b) => excludedBrands.includes(b.toLowerCase()))) {
      continue
    }
    const size = pickVariantForDenomination(product.variants, variation.denomination_per_unit)
    if (!size || !variantInStock(size)) {
      continue
    }
    out.push({ product, size, category_handle: category })
  }
  return out
}

/** The variant that is exactly the whole bundle amount (a real "1oz" price), when it differs from the size variant. */
export function bundleSizeVariant(product: CatalogProduct, variation: DealVariation, size: CatalogVariant): CatalogVariant | null {
  const amount = bundleAmount(variation)
  if (sameDenomination(variation.denomination_per_unit, amount)) {
    return null
  }
  const v = pickVariantForDenomination(product.variants, amount)
  return v && v.id !== size.id ? v : null
}

/**
 * Most units of one strain the bundle may hold: the deal's limit, one when its stock is at or below the
 * low-stock threshold, never more than is available, and never more than the bundle size.
 */
export function maxUnitsPerStrain(
  deal: Pick<DealConfig, "max_per_strain" | "low_stock_threshold">,
  variation: DealVariation,
  size: CatalogVariant
): number {
  if (!variantInStock(size)) {
    return 0
  }
  let max = Math.max(1, deal.max_per_strain)
  if (deal.low_stock_threshold !== null && deal.low_stock_threshold !== undefined && size.available !== null && size.available <= deal.low_stock_threshold) {
    max = 1
  }
  if (size.available !== null && !size.allow_backorder && size.manage_inventory !== false) {
    max = Math.min(max, Math.max(0, size.available))
  }
  return Math.min(max, variation.total_units)
}
