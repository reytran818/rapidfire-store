import type { CardVariant, RecommendationCard, SnapshotProduct, SnapshotVariant } from "./types"

export type LiveVariantState = {
  price: number | null
  in_stock: boolean
  /** Reorder may buy an allowed backorder without claiming physical stock. */
  purchasable?: boolean
  /** Units that can be bought now; null when stock is not limiting (untracked or backorder allowed). */
  available?: number | null
}

/**
 * Applies fresher price and stock (looked up for just the products about to
 * be returned) over the snapshot's copy and recomputes the product-level
 * fields. A supplied live map is authoritative: missing variants are unavailable.
 * Null is reserved for pure snapshot calculations, never an origin response.
 */
export function overlayProduct(
  product: SnapshotProduct,
  live: ReadonlyMap<string, LiveVariantState> | null
): SnapshotProduct {
  if (!live) return product
  const variants: SnapshotVariant[] = product.variants.map((v) => {
    const state = live.get(v.id)
    return state ? { ...v, price: state.price, in_stock: state.in_stock && state.price !== null }
      : { ...v, price: null, in_stock: false }
  })
  const inStock = variants.filter((v) => v.in_stock && v.price !== null).map((v) => v.price as number)
  const all = variants.filter((v) => v.price !== null).map((v) => v.price as number)
  const prices = inStock.length ? inStock : all
  return {
    ...product,
    variants,
    in_stock: variants.some((v) => v.in_stock),
    from_price: prices.length ? Math.min(...prices) : null,
  }
}

export function toCardVariant(
  variant: SnapshotVariant,
  product: Pick<SnapshotProduct, "unit">,
  currencyCode: string
): CardVariant {
  return {
    id: variant.id,
    title: variant.title,
    denomination: variant.denomination,
    unit: product.unit,
    price: variant.price,
    currency_code: currencyCode,
    in_stock: variant.in_stock,
  }
}

/** The lightweight card every rail renders. No metadata, no descriptions, no lab data. */
export function toCard(
  product: SnapshotProduct,
  currencyCode: string,
  extra: { reason?: string; basis?: string } = {}
): RecommendationCard {
  const card: RecommendationCard = {
    id: product.id,
    handle: product.handle,
    title: product.title,
    thumbnail: product.thumbnail,
    brand: product.brand,
    strain_type: product.strain_type,
    tier: product.tier,
    category: product.category_id
      ? {
          id: product.category_id,
          handle: product.category_handle ?? "",
          name: product.category_name ?? "",
        }
      : null,
    from_price: product.from_price,
    currency_code: currencyCode,
    in_stock: product.in_stock,
    unit: product.unit,
  }
  if (extra.reason) card.reason = extra.reason
  if (extra.basis) card.basis = extra.basis
  return card
}
