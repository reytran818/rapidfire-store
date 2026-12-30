import { TIP_CATEGORY_ALLOW_LIST, cartTipSettings, type CartTipSettings } from "./cart-tip-settings"
import { expectedShippingCents, itemTotalFloorCents, type TierPrice } from "./shipping-tier"

// The honest cart tip: ONE small in-stock addition that lowers shipping, with the true change of the total.
// Everything here is pure; the reader (cart-tip-read.ts) gathers the facts. The figure is built from the same
// shipping-tier function the settle step and the completion guard use, never from browser arithmetic. Any doubt
// (a promotion, a credit line, an unreadable tier, a total that is not items plus shipping) means no tip.

export { TIP_CATEGORY_ALLOW_LIST, cartTipSettings, DEFAULT_CART_TIP, type CartTipSettings } from "./cart-tip-settings"

/** What the item is, after its name: many names ("Black Edition") say nothing alone. The size is not repeated when the subtitle already holds it as whole words ("Pack of 11 units" does not hold "1 unit"). */
export const tipLabel = (subtitle?: string | null, size?: string | null) => {
  const what = subtitle?.trim(), unit = size?.trim()
  if (!what || !unit) return what || unit || null
  const words = (t: string) => t.toLowerCase().split(/[^\p{L}\p{N}.]+/u).filter(Boolean)
  const have = words(what), need = words(unit)
  const holds = need.length > 0 && have.some((_, i) => need.every((w, j) => have[i + j] === w))
  return holds ? what : `${what} \u00b7 ${unit}`
}

/** True when every category of the product is on the allow-list (and it has at least one). */
export const allowedForTip = (handles: string[], excluded: string[] = []) => {
  const out = new Set(excluded.map((h) => h.toLowerCase()))
  return handles.length > 0 && handles.every((h) => TIP_CATEGORY_ALLOW_LIST.includes(h.toLowerCase()) && !out.has(h.toLowerCase()))
}

export type TipCandidate = {
  variant_id: string
  product_id: string
  handle: string
  title: string
  size_label: string | null
  thumbnail: string | null
  category_ids: string[]
  category_handles: string[]
  unit: unknown
  price_cents: number
  currency_code: string
  tax_inclusive: boolean
  stock: number | null
  manage_inventory: boolean
  allow_backorder: boolean
  /** inventory items the size draws on; empty = unknown, never suggested */
  inventory_item_ids: string[]
  /** no price or active price list depends on anything but the region (pricedForEveryone) */
  priced_for_everyone: boolean
}

export type TipCart = {
  currency_code: string
  item_total_cents: number
  shipping_cents: number
  total_cents: number
  /** variant id -> quantity, ordinary lines only */
  lines: Record<string, number>
  /** category ids of the lines, one entry per line */
  line_category_ids: string[]
  shipping_option_count: number
  has_promotion: boolean
  has_credit_line: boolean
  has_automatic_promotion: boolean
  completed: boolean
  /** inventory items the cart's lines draw on */
  line_inventory_item_ids: string[]
  /** groups of the cart's customer; a group price may differ from the public one */
  customer_group_count: number
  tax_inclusive: boolean | null
  /** What the cart on screen shows as its total now. Without a shipping method that is the items only; defaults to `total_cents`. */
  cart_total_cents?: number
}

export type CartTip = {
  variant_id: string
  product_id: string
  title: string
  size_label: string | null
  thumbnail: string | null
  price_cents: number
  shipping_from_cents: number
  shipping_to_cents: number
  total_change_cents: number
  /** The total WITH shipping now (the shipping the cart has, or the one option it would get). */
  total_now_cents: number
  total_after_cents: number
  /** The total the cart on screen shows now: equals `total_now_cents` once a method is chosen, the items only before. The quote is matched against it. */
  cart_total_cents: number
  lines_key: string
}

export const linesKey = (lines: Record<string, number>) =>
  Object.entries(lines).filter(([, q]) => q > 0).sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, q]) => `${id}:${q}`).join("|")

/** The whole price of the cart after one unit of `variant` is added, in cents, by the store's own tier rule. Null = cannot tell. */
export function totalAfterAdding(cart: TipCart, prices: TierPrice[], priceCents: number): { shipping: number; total: number } | null {
  const shipping = expectedShippingCents(prices, cart.currency_code, itemTotalFloorCents((cart.item_total_cents + priceCents) / 100))
  return shipping === null ? null : { shipping, total: cart.item_total_cents + priceCents + shipping }
}

export function chooseTip(cart: TipCart, prices: TierPrice[], candidates: TipCandidate[], settings: CartTipSettings): CartTip | null {
  if (!settings.enabled || !cartTipSettings.safeParse(settings).success) return null
  if (cart.customer_group_count > 0) return null
  if (cart.completed || cart.has_promotion || cart.has_credit_line || cart.has_automatic_promotion) return null
  if (cart.shipping_option_count !== 1 || cart.tax_inclusive !== true || !Object.keys(cart.lines).length) return null
  if (![cart.item_total_cents, cart.shipping_cents, cart.total_cents].every(Number.isSafeInteger)) return null
  // The stored shipping must be what the tier says now, and the total exactly items plus shipping: otherwise some other
  // rule is in play and no honest difference can be computed.
  const nowTier = expectedShippingCents(prices, cart.currency_code, itemTotalFloorCents(cart.item_total_cents / 100))
  if (nowTier === null || nowTier !== cart.shipping_cents || cart.total_cents !== cart.item_total_cents + cart.shipping_cents) return null
  if (cart.shipping_cents <= 0) return null

  const excludedProducts = new Set(settings.excluded_product_handles.map((h) => h.toLowerCase()))
  const inCart = new Set(Object.keys(cart.lines))
  const cartItems = new Set(cart.line_inventory_item_ids)
  const lineCategories = new Map<string, number>()
  for (const id of cart.line_category_ids) lineCategories.set(id, (lineCategories.get(id) ?? 0) + 1)

  const scored = candidates.flatMap((c) => {
    if (inCart.has(c.variant_id) || excludedProducts.has(c.handle.toLowerCase())) return []
    if (!allowedForTip(c.category_handles, settings.excluded_category_handles)) return []
    // Same stock as a line already in the cart: its units are committed to the cart, so the candidate's own count is not honest.
    if (!c.inventory_item_ids.length || c.inventory_item_ids.some((id) => cartItems.has(id))) return []
    if (!c.priced_for_everyone) return []
    if (c.unit === "g" || c.unit === "oz") return []
    if (c.currency_code !== cart.currency_code || c.tax_inclusive !== true) return []
    if (!Number.isSafeInteger(c.price_cents) || c.price_cents <= 0 || c.price_cents > settings.max_price_cents) return []
    if (!c.manage_inventory || c.allow_backorder || c.stock == null || !Number.isSafeInteger(c.stock) || c.stock < 1) return []
    const after = totalAfterAdding(cart, prices, c.price_cents)
    if (!after || after.shipping >= cart.shipping_cents) return []
    const same = c.category_ids.reduce((n, id) => n + (lineCategories.get(id) ?? 0), 0)
    return [{ c, after, same, change: after.total - cart.total_cents }]
  })
  // Relevance first (same category as the cart's lines), then the smaller change in the total, then the smaller price.
  scored.sort((a, b) => b.same - a.same || a.change - b.change || a.c.price_cents - b.c.price_cents || (a.c.variant_id < b.c.variant_id ? -1 : 1))
  const best = scored[0]
  if (!best) return null
  return {
    variant_id: best.c.variant_id,
    product_id: best.c.product_id,
    title: best.c.title,
    size_label: best.c.size_label,
    thumbnail: best.c.thumbnail,
    price_cents: best.c.price_cents,
    shipping_from_cents: cart.shipping_cents,
    shipping_to_cents: best.after.shipping,
    total_change_cents: best.change,
    total_now_cents: cart.total_cents,
    total_after_cents: best.after.total,
    cart_total_cents: cart.cart_total_cents ?? cart.total_cents,
    lines_key: linesKey(cart.lines),
  }
}

/**
 * How high a tip can reach: the highest price in the pool that staff settings allow (0 when nothing qualifies). It uses
 * the settings and the pool only, never the cart, so it is an upper bound: a cart whose shipping would not drop even
 * with an item of this price has no tip. No product data leaves with it, only the number.
 */
export function tipReachCents(candidates: TipCandidate[], settings: CartTipSettings): number {
  if (!settings.enabled) return 0
  const excludedProducts = new Set(settings.excluded_product_handles.map((h) => h.toLowerCase()))
  let reach = 0
  for (const c of candidates) {
    if (excludedProducts.has(c.handle.toLowerCase()) || !allowedForTip(c.category_handles, settings.excluded_category_handles)) continue
    if (!c.inventory_item_ids.length || !c.priced_for_everyone || c.unit === "g" || c.unit === "oz" || c.tax_inclusive !== true) continue
    if (!Number.isSafeInteger(c.price_cents) || c.price_cents <= 0 || c.price_cents > settings.max_price_cents) continue
    if (!c.manage_inventory || c.allow_backorder || c.stock == null || !Number.isSafeInteger(c.stock) || c.stock < 1) continue
    if (c.price_cents > reach) reach = c.price_cents
  }
  return reach
}

/** True when an item costing `priceCents` would bring shipping below `shippingCents` (the best case: shipping never rises with the total). */
export function couldLowerShipping(cart: Pick<TipCart, "currency_code" | "item_total_cents" | "shipping_cents">, prices: TierPrice[], priceCents: number): boolean {
  if (priceCents <= 0 || cart.shipping_cents <= 0) return false
  const after = totalAfterAdding(cart as TipCart, prices, priceCents)
  return !!after && after.shipping < cart.shipping_cents
}
