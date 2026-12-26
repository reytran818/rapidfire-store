import type { HttpTypes } from "@medusajs/types"

/** What is said about things that were put into a cart after it was handed over to be paid. Nothing when all of them are in a new cart. */
export const ADDED_SINCE = {
  waiting: "We could not move what you added since to a new cart yet. Please check again in a minute.",
  short: "Some of what you added since is not available any more.",
  unknown: "If you added something after paying, please add it again.",
}

/** What a cart holds beyond `before` (line id and quantity), as another cart wants it. */
export const addedSince = (items: HttpTypes.StoreCartLineItem[], before: ReadonlyMap<string, number>) =>
  items
    .map(({ id, variant_id, quantity }) => ({ variantId: variant_id ?? "", quantity: quantity - (before.get(id) ?? 0) }))
    .filter(({ quantity }) => quantity > 0)
