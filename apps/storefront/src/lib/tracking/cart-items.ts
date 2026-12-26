import type { TrackItem } from "./types"

export type CartLike = {
  id: string
  currency_code?: string | null
  total?: number | null
  items?: { product_id?: string | null; variant_id?: string | null; product_title?: string | null; title?: string | null; unit_price?: number | null; quantity?: number | null }[] | null
}

/** Catalogue facts of a cart's lines (ids, title, unit price, quantity): never an address or a name. */
export function cartTrackItems(cart: CartLike | null | undefined): TrackItem[] {
  return (cart?.items ?? []).map((l) => ({
    productId: l.product_id ?? null,
    variantId: l.variant_id ?? null,
    title: l.product_title ?? l.title ?? null,
    price: l.unit_price ?? null,
    quantity: l.quantity ?? 1,
  }))
}
