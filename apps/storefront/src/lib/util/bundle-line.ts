// A deal-bundle line in the bag, cart and order: `metadata.bundle` is written (and signed) by the server when
// the bundle is added (apps/backend/src/lib/deals). The label is for display only; the price is the line's own.

export type BundleMeta = {
  instance_id: string
  deal_id?: string
  deal_title?: string
  variation_index?: number
  variation_label?: string
  bundle_total_cents?: number
  list_unit_cents?: number
}

export function bundleOf(item: { metadata?: Record<string, unknown> | null } | null | undefined): BundleMeta | null {
  const b = (item?.metadata as { bundle?: BundleMeta } | null | undefined)?.bundle
  return b && typeof b.instance_id === "string" ? b : null
}
