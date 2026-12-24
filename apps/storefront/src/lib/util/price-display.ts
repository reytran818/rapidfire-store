/**
 * What a shopper sees as a price. It comes ONLY from Medusa's
 * `variant.calculated_price`, which is also what the bag and checkout charge,
 * so the price on a tile, the product page and the bag can never differ.
 * Never read `variant.metadata.sale_price` (legacy import data): sales are
 * Medusa price lists (type "sale"), managed in the admin under Pricing.
 *
 * Pure (no server-only imports) so it can be unit tested.
 */

type Amount = number | null | undefined

/** The fields of `StoreCalculatedPrice` the display needs. */
export type CalculatedPriceLike = {
  calculated_amount?: Amount
  original_amount?: Amount
}

export type PriceDisplay = {
  /** Price charged (the sale price when a price list applies). */
  price: number
  /** Regular price, to strike through; null unless it is above `price`. */
  originalPrice: number | null
}

const isAmount = (n: Amount): n is number =>
  typeof n === "number" && Number.isFinite(n)

/**
 * `price` = calculated_amount; `originalPrice` = original_amount only when
 * original_amount > calculated_amount (a strike-through is shown only then).
 * Returns null when Medusa returned no calculated price for the variant.
 */
export const priceDisplay = (
  calculatedPrice: CalculatedPriceLike | null | undefined
): PriceDisplay | null => {
  if (!calculatedPrice || !isAmount(calculatedPrice.calculated_amount)) {
    return null
  }
  const price = calculatedPrice.calculated_amount
  const original = calculatedPrice.original_amount
  return {
    price,
    originalPrice: isAmount(original) && original > price ? original : null,
  }
}

/**
 * The "Deal" badge and the sale view: a size the shopper can buy whose
 * calculated price is below its original (the backend Sale rail rule). A
 * sold-out discounted size beside a full-price size in stock does not qualify.
 */
export const hasDeal = (
  variants: { purchasable: boolean; originalPrice: number | null }[]
) => variants.some((v) => v.purchasable && v.originalPrice !== null)

/** The fields of a cart or order line item the price display needs. */
export type LinePriceLike = {
  quantity: number
  unit_price?: Amount
  /** Medusa's regular price when the line was priced from a sale price list. */
  compare_at_unit_price?: Amount
  total?: Amount
  original_total?: Amount
}

export type LinePriceDisplay = {
  /** What the line costs (after any promotion): `total`. */
  total: number
  /** Regular total to strike through (the sale's compare-at, or the pre-promotion total); null unless above `total`. */
  regularTotal: number | null
  /** `total` per unit. */
  unit: number
  /** Regular price per unit to strike through; null unless above `unit`. */
  regularUnit: number | null
}

/**
 * Line item price for the bag, checkout summary and order pages. A sale price
 * list sets `unit_price` to the sale price and `compare_at_unit_price` to the
 * regular price; `original_total` is only the pre-promotion total (equal to
 * `total` for a sale), so the strike-through takes the larger of the two.
 */
export const linePriceDisplay = (item: LinePriceLike): LinePriceDisplay => {
  const quantity = item.quantity > 0 ? item.quantity : 1
  const unitPrice = isAmount(item.unit_price) ? item.unit_price : 0
  const total = isAmount(item.total) ? item.total : unitPrice * quantity
  const compareAt =
    isAmount(item.compare_at_unit_price) &&
    item.compare_at_unit_price > unitPrice
      ? item.compare_at_unit_price * quantity
      : 0
  const original = isAmount(item.original_total) ? item.original_total : 0
  const regular = Math.max(compareAt, original)
  const regularTotal = regular > total ? regular : null
  return {
    total,
    regularTotal,
    unit: total / quantity,
    regularUnit: regularTotal === null ? null : regularTotal / quantity,
  }
}
