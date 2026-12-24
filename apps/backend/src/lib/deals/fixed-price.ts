import type { DealConfig, DealVariation } from "./config"
import { bundleSizeVariant, type CatalogProduct, eligibleForVariation } from "./eligibility"
import { productPriceForBundle } from "./pricing"

// The fixed-price guard. A variation's fixed price replaces the old rule ("average of the picked products' bundle prices,
// rounded up to $5"), so nothing else stops it from giving the bundle away ($0) or costing as much as, or more than,
// buying the same units one by one. It is checked in two places with the same rules:
//   - when staff save a deal (against the average regular total of the products that can fill it today), and
//   - when a shopper's pick is priced (against the real regular total of exactly those units).
// Block = refuse. Warn = allowed, but staff are told: the saving is above the configured maximum (deals & fees setting
// `deal_max_saving_percent`; 0 turns the warning off). Saving percent = (regular - fixed) / regular.

export type FixedPriceFinding = {
  severity: "block" | "warn"
  code: "fixed_price_zero" | "fixed_price_not_below_regular" | "saving_above_max"
  message: string
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`

export function assessFixedPrice(input: {
  fixed_cents: number | null | undefined
  /** What the same units cost one by one, or null when it cannot be known. */
  regular_total_cents: number | null | undefined
  /** Warn when the saving is above this percent; 0 = no warning. */
  max_saving_percent: number
}): FixedPriceFinding[] {
  const fixed = input.fixed_cents
  if (fixed === null || fixed === undefined) {
    return []
  }
  if (fixed <= 0) {
    return [{ severity: "block", code: "fixed_price_zero", message: "A fixed price must be more than $0. Clear it to price the deal by the usual rule." }]
  }
  const regular = input.regular_total_cents
  if (regular === null || regular === undefined || regular <= 0) {
    return []
  }
  if (fixed >= regular) {
    return [
      {
        severity: "block",
        code: "fixed_price_not_below_regular",
        message: `The fixed price ${dollars(fixed)} is at or above the regular total ${dollars(regular)}, so the bundle saves nothing.`,
      },
    ]
  }
  const saving = ((regular - fixed) / regular) * 100
  if (input.max_saving_percent > 0 && saving > input.max_saving_percent + 1e-9) {
    return [
      {
        severity: "warn",
        code: "saving_above_max",
        message: `The fixed price ${dollars(fixed)} saves ${Math.round(saving)}% against the regular total ${dollars(regular)}, above the ${input.max_saving_percent}% maximum you set.`,
      },
    ]
  }
  return []
}

/**
 * The regular total of one bundle of this variation, averaged over the products that can fill it today (the same basis as the
 * deal's own pricing rule, before rounding). Null when no product qualifies.
 */
export function referenceRegularTotalCents(
  deal: Pick<DealConfig, "category_handles" | "excluded">,
  variation: DealVariation,
  products: CatalogProduct[]
): number | null {
  const prices = eligibleForVariation(deal, variation, products).map(({ product, size }) =>
    Math.round(
      productPriceForBundle(
        {
          product_id: product.id,
          unit_price_cents: size.price_cents as number,
          bundle_size_price_cents: bundleSizeVariant(product, variation, size)?.price_cents ?? null,
        },
        variation
      )
    )
  )
  if (!prices.length) {
    return null
  }
  return Math.round(prices.reduce((a, b) => a + b, 0) / prices.length)
}
