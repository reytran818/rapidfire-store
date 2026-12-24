import { allocateCents } from "../pricing-rules/money"
import { DealVariation, bundleAmount } from "./config"

// Bundle pricing, the previous app's rule, computed on the server:
//   price of one product = its price for the WHOLE bundle amount: the variant of exactly that size when
//                          it has one (a real "1 oz" price), else the unit price x amount / unit size;
//   bundle total         = the average of that over the DISTINCT products picked, rounded UP to the next $5;
//   or the variation's fixed price when one is set.
// The total is then spread back over the units so line totals add up to the cent.

export type PricedProduct = {
  product_id: string
  /** Price in cents of the variant picked for one unit (the selection size). */
  unit_price_cents: number
  /** Price in cents of the variant that is exactly the bundle amount, when the product has one. */
  bundle_size_price_cents?: number | null
}

export const BUNDLE_ROUNDING_CENTS = 500

/** Price of the whole bundle amount for one product, in cents (can be fractional for the linear case). */
export function productPriceForBundle(product: PricedProduct, variation: DealVariation): number {
  if (product.bundle_size_price_cents && product.bundle_size_price_cents > 0) {
    return product.bundle_size_price_cents
  }
  return (product.unit_price_cents * bundleAmount(variation)) / variation.denomination_per_unit
}

/** Average over distinct products, rounded up to the next $5, in cents. Exact integer maths. */
export function bundleTotalCents(products: PricedProduct[], variation: DealVariation): number {
  if (variation.fixed_price_cents !== null && variation.fixed_price_cents !== undefined) {
    return variation.fixed_price_cents
  }
  const distinct = new Map<string, PricedProduct>()
  for (const p of products) {
    distinct.set(p.product_id, p)
  }
  if (!distinct.size) {
    return 0
  }
  // Work in units of 1/n cent: sum of per-product bundle prices is rational (linear case), so round the
  // per-product price to a whole cent first, as the old app did with integer cents.
  const prices = Array.from(distinct.values()).map((p) => Math.round(productPriceForBundle(p, variation)))
  const sum = prices.reduce((a, b) => a + b, 0)
  return Math.ceil(sum / (prices.length * BUNDLE_ROUNDING_CENTS)) * BUNDLE_ROUNDING_CENTS
}

export type BundleUnit = { variant_id: string; product_id: string; list_cents: number }

export type BundleLine = {
  variant_id: string
  product_id: string
  quantity: number
  /** Charged price of each unit on this line, in cents. */
  unit_cents: number
  /** The regular price of one unit (struck through in the cart). */
  list_cents: number
}

/**
 * Spreads `totalCents` over the picked units in proportion to their regular price (largest remainder, so
 * the units add up to the total exactly) and merges equal units of a variant into lines. A variant whose
 * units end up one cent apart becomes two lines.
 */
export function allocateBundleLines(totalCents: number, units: BundleUnit[]): BundleLine[] {
  const shares = allocateCents(
    totalCents,
    units.map((u) => u.list_cents)
  )
  const lines = new Map<string, BundleLine>()
  units.forEach((unit, i) => {
    const key = `${unit.variant_id}|${shares[i]}`
    const existing = lines.get(key)
    if (existing) {
      existing.quantity += 1
    } else {
      lines.set(key, {
        variant_id: unit.variant_id,
        product_id: unit.product_id,
        quantity: 1,
        unit_cents: shares[i],
        list_cents: unit.list_cents,
      })
    }
  })
  return Array.from(lines.values())
}

export type BundlePrice = {
  /** What the bundle costs, cents. Never more than buying the units one by one. */
  total_cents: number
  /** The units at their regular prices, cents. */
  list_cents: number
  savings_cents: number
}

/**
 * The price of a picked bundle. The old rule can land above the regular price (an average rounded up to
 * $5 on cheap products); a deal never costs more than the units alone, so the total is capped at the
 * regular price (a fixed price above the picked units' own total is capped at that total).
 */
export function priceBundle(products: PricedProduct[], units: BundleUnit[], variation: DealVariation): BundlePrice {
  const list = units.reduce((a, u) => a + u.list_cents, 0)
  const computed = bundleTotalCents(products, variation)
  // Also for a fixed price: staff check it against an AVERAGE of eligible products, so a cheaper pick can cost less than
  // the fixed price; it is then charged at the units' own price instead of refusing a legitimate deal.
  const total = Math.min(computed, list)
  return { total_cents: total, list_cents: list, savings_cents: Math.max(0, list - total) }
}
