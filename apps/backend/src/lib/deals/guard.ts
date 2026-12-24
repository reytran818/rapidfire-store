import { amountToCents } from "../pricing-rules/money"
import { DealConfig, MAX_BUNDLES_PER_CART, dealVersion } from "./config"
import { BundleLineClaim, verifyBundleLine } from "./sign"

// Completion check for bundles: every custom-priced line must be a bundle line the server signed, and every
// bundle must still be whole (its lines add up to the units and the price it was SOLD at, both inside the signature).
//   mode "live"    (default): also that the deal is still live and unedited since the bundle was priced, and the bag limit.
//   mode "settled": money has already moved (a crypto payment on its way, a captured card): only the integrity checks
//                   (signature, wholeness) apply; a deal switched to draft or edited afterwards must never refuse a paid order.
// Freshness: live mode can also be given today's price per bundle (`repriced`); a bundle whose price moved since it was added
// (a sale ended, a price changed) is refused like an edited deal. Settled carts are never repriced.

export type CartItemForBundles = {
  id?: string
  variant_id?: string | null
  quantity?: unknown
  unit_price?: unknown
  is_custom_price?: boolean | null
  metadata?: Record<string, unknown> | null
}

type BundleMeta = {
  instance_id?: string
  deal_id?: string
  variation_index?: number
  bundle_units?: number
  bundle_total_cents?: number
  deal_version?: string
  sig?: string
}

export type BundleCheck = { ok: true } | { ok: false; message: string }

const BROKEN = "A deal bundle in your cart is incomplete or has changed. Remove it and build it again from the Deals page."
const UNAVAILABLE = "A deal in your cart is no longer available. Remove it to continue."
const CHANGED = "A deal in your cart changed after you added it. Remove the bundle and build it again from the Deals page."
const TOO_MANY = `A cart can hold at most ${MAX_BUNDLES_PER_CART} deal bundles. Remove one to continue.`

export function checkBundles(input: {
  cartId: string
  items: CartItemForBundles[]
  deals: Map<string, DealConfig>
  secret?: string
  mode?: "live" | "settled"
  /**
   * Live mode only: what each bundle instance costs TODAY (cents, from `repriceBundles`), or null when the pick can no longer
   * be priced. A total that differs from the signed one is refused as changed. An instance absent from the map is not judged.
   */
  repriced?: Map<string, number | null>
}): BundleCheck {
  const settled = input.mode === "settled"
  const groups = new Map<string, { units: number; cents: number; meta: BundleMeta }>()
  for (const item of input.items) {
    const meta = (item.metadata?.bundle ?? null) as BundleMeta | null
    const quantity = Number(item.quantity)
    const unitCents = amountToCents(item.unit_price)
    const custom = item.is_custom_price === true
    let valid = false
    if (meta && typeof meta === "object" && item.variant_id) {
      const claim: BundleLineClaim = {
        cart_id: input.cartId,
        instance_id: String(meta.instance_id ?? ""),
        deal_id: String(meta.deal_id ?? ""),
        variation_index: Number(meta.variation_index),
        variant_id: item.variant_id,
        quantity,
        unit_cents: unitCents,
        bundle_units: Number(meta.bundle_units),
        bundle_total_cents: Number(meta.bundle_total_cents),
        deal_version: String(meta.deal_version ?? ""),
      }
      valid = verifyBundleLine(claim, meta.sig, input.secret)
    }
    if (!valid) {
      if (custom) {
        return { ok: false, message: BROKEN }
      }
      continue
    }
    const m = meta as BundleMeta
    const key = String(m.instance_id)
    const group = groups.get(key) ?? { units: 0, cents: 0, meta: m }
    group.units += quantity
    group.cents += quantity * unitCents
    groups.set(key, group)
  }
  if (!settled && groups.size > MAX_BUNDLES_PER_CART) {
    return { ok: false, message: TOO_MANY }
  }
  for (const group of groups.values()) {
    const units = Number(group.meta.bundle_units)
    if (group.units !== units || group.cents !== Number(group.meta.bundle_total_cents)) {
      return { ok: false, message: BROKEN }
    }
    if (settled) {
      continue
    }
    const deal = input.deals.get(String(group.meta.deal_id))
    if (!deal || deal.status !== "active") {
      return { ok: false, message: UNAVAILABLE }
    }
    const variation = deal.variations[Number(group.meta.variation_index)]
    if (!variation || variation.total_units !== group.units) {
      return { ok: false, message: BROKEN }
    }
    if (dealVersion(deal) !== String(group.meta.deal_version ?? "")) {
      return { ok: false, message: CHANGED }
    }
    const current = input.repriced?.get(String(group.meta.instance_id))
    if (current !== undefined && current !== Number(group.meta.bundle_total_cents)) {
      return { ok: false, message: CHANGED }
    }
  }
  return { ok: true }
}
