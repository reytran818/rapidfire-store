import { bundleOf } from "@lib/util/bundle-line"
import type { HttpTypes } from "@medusajs/types"

/**
 * The last server cart, kept in localStorage so the bag renders instantly when
 * the page is older than the cart (a cached page, the back/forward cache, a
 * slow first response) and then reconciles with the server. It is only ever a
 * copy of what the server said, never an authority: checkout and totals always
 * use the live cart.
 */
const KEY = "rf:bag:v1"
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export type SnapshotLine = {
  id: string
  variant_id: string | null
  product_id: string | null
  product_handle: string | null
  product_title: string | null
  title: string
  variant_title: string | null
  thumbnail: string | null
  unit_price: number
  compare_at_unit_price: number | null
  quantity: number
  created_at: string | null
  /** The mark of a deal-bundle line, which no stepper may change. */
  metadata: Record<string, unknown> | null
  variant: { title: string | null; metadata: Record<string, unknown> | null } | null
  product: { metadata: Record<string, unknown> | null } | null
}

export type BagSnapshot = {
  /** 2: a copy from before the bundle mark was kept is dropped. */
  v: 2
  cartId: string
  /** `cart.updated_at` of the cart this was taken from. */
  updatedAt: string
  currency: string
  savedAt: number
  lines: SnapshotLine[]
}

const store = (): Storage | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage
  } catch {
    return null
  }
}

const iso = (value: unknown) =>
  value instanceof Date ? value.toISOString() : typeof value === "string" ? value : ""

export function writeBagSnapshot(cart: HttpTypes.StoreCart) {
  const ls = store()
  if (!ls) return
  const snapshot: BagSnapshot = {
    v: 2,
    cartId: cart.id,
    updatedAt: iso(cart.updated_at),
    currency: cart.currency_code ?? "usd",
    savedAt: Date.now(),
    lines: (cart.items ?? []).map((l) => ({
      metadata: bundleOf(l) && { bundle: bundleOf(l) },
      id: l.id,
      variant_id: l.variant_id ?? null,
      product_id: l.product_id ?? null,
      product_handle: l.product_handle ?? null,
      product_title: l.product_title ?? null,
      title: l.title,
      variant_title: l.variant_title ?? l.variant?.title ?? null,
      thumbnail: l.thumbnail ?? null,
      unit_price: l.unit_price,
      compare_at_unit_price: l.compare_at_unit_price ?? null,
      quantity: l.quantity,
      created_at: iso(l.created_at) || null,
      variant: l.variant
        ? {
            title: l.variant.title ?? null,
            metadata: {
              denomination: (l.variant.metadata as Record<string, unknown> | null)?.denomination,
            },
          }
        : null,
      product: l.product
        ? {
            metadata: {
              unit: (l.product.metadata as Record<string, unknown> | null)?.unit,
            },
          }
        : null,
    })),
  }
  try {
    ls.setItem(KEY, JSON.stringify(snapshot))
  } catch {
    // quota or blocked storage: no instant render next time
  }
}

export function readBagSnapshot(): BagSnapshot | null {
  const ls = store()
  if (!ls) return null
  try {
    const parsed = JSON.parse(ls.getItem(KEY) ?? "null") as BagSnapshot | null
    if (
      !parsed ||
      parsed.v !== 2 ||
      typeof parsed.cartId !== "string" ||
      !Array.isArray(parsed.lines) ||
      Date.now() - parsed.savedAt > MAX_AGE_MS
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export function clearBagSnapshot() {
  try {
    store()?.removeItem(KEY)
  } catch {
    // ignore
  }
}

/** True when `a` is a later timestamp than `b` (ISO strings or empty). */
export const isNewer = (a: string, b: string) =>
  (Date.parse(a) || 0) > (Date.parse(b) || 0)
