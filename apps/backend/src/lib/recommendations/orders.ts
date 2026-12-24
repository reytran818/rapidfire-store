import { isOrderPaid } from "../../modules/cashapp-payment/lib/fulfillment-guard"
import { isLegacyOrder } from "../email/order-view"
import { toNumber } from "./normalize"
import type { RawOrder, RawOrderItem, Snapshot } from "./types"

/** Existing forecast and reminder contract. Purchase claims use isVerifiedPaidOrder instead. */
export function isPaidOrder(order: RawOrder): boolean {
  if ((order.payment_collections ?? []).some((collection) => collection?.status === "completed")) return true
  const legacy = order.metadata?.legacy_payment as { status?: unknown } | undefined
  return isLegacyOrder(order) && legacy?.status === "completed"
}

/** Recommendation purchase evidence uses the fulfillment rule, never status or legacy metadata alone. */
export function isVerifiedPaidOrder(order: RawOrder): boolean {
  return isOrderPaid(order)
}

/** Cancelled before any payment was taken (unpaid cancelled orders never count). */
export function isCancelledBeforePayment(order: RawOrder): boolean {
  return order.status === "canceled" && !isPaidOrder(order)
}

/** Purchase claims require verified paid history, excluding drafts. */
export function isBuyAgainEligible(order: RawOrder): boolean {
  if (order.status === "draft") return false
  return isVerifiedPaidOrder(order)
}

/** Distinct buyer key used by the privacy threshold. */
export function buyerKey(order: RawOrder): string {
  return order.customer_id ? `c:${order.customer_id}` : `o:${order.id}`
}

export type ResolvedLine = {
  product_id: string
  variant_id: string | null
  quantity: number
  title: string
  /** Unit price the customer paid (major units), when known. */
  unit_price: number | null
}

type Catalog = Pick<Snapshot, "products" | "legacy_ids">

function pickVariantByDenomination(
  catalog: Catalog,
  productId: string,
  denomination: number | null
): string | null {
  if (denomination === null) return null
  const product = catalog.products[productId]
  const match = product?.variants.find(
    (v) => v.denomination !== null && Math.abs(v.denomination - denomination) < 1e-9
  )
  return match?.id ?? null
}

/**
 * Maps an order line to a product and size. Native lines carry product_id and
 * variant_id. Imported legacy lines normally do too (the importer matched
 * them), but a line the importer could not match only has
 * metadata.legacy_product_id (the Convex product id, `product.metadata.legacy_id`)
 * and metadata.legacy_denomination: it is matched here through the catalog's
 * legacy id map and the variant's denomination. Fee lines (no product) resolve
 * to null.
 */
export function resolveLine(item: RawOrderItem, catalog: Catalog): ResolvedLine | null {
  const meta = (item.metadata ?? {}) as Record<string, unknown>
  let productId = item.product_id ?? null
  if (!productId) {
    const legacyId = typeof meta.legacy_product_id === "string" ? meta.legacy_product_id : null
    productId = legacyId ? catalog.legacy_ids[legacyId] ?? null : null
  }
  if (!productId) return null

  let variantId = item.variant_id ?? null
  const product = catalog.products[productId]
  if (product) {
    const known = variantId ? product.variants.some((v) => v.id === variantId) : false
    if (!known) {
      variantId = pickVariantByDenomination(catalog, productId, toNumber(meta.legacy_denomination))
    }
  }

  const quantity = Math.max(1, Math.floor(toNumber(item.quantity) ?? toNumber(item.detail?.quantity) ?? 1))
  return {
    product_id: productId,
    variant_id: variantId,
    quantity,
    title: item.title ?? product?.title ?? "",
    unit_price: toNumber(item.unit_price),
  }
}

export function resolveOrderLines(order: RawOrder, catalog: Catalog): ResolvedLine[] {
  const lines: ResolvedLine[] = []
  for (const item of order.items ?? []) {
    const line = resolveLine(item, catalog)
    if (line) lines.push(line)
  }
  return lines
}
