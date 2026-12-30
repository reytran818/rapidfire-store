// The honest cart tip, storefront side. The numbers come from the backend (GET /store/carts/:id/tip); nothing here
// computes a price. This file only decides whether a quote still belongs to the cart on screen and words it.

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
  /** The total with shipping now (the shipping the cart has, or the one it would get). */
  total_now_cents: number
  /** The total the cart on screen shows now (the items only before a shipping method is chosen). */
  cart_total_cents?: number
  total_after_cents: number
  lines_key: string
}

type CartLike = {
  total?: number | null
  items?: { variant_id?: string | null; quantity?: number | null }[] | null
}

/** Same key the backend builds: "variant:quantity" pairs, sorted, joined by "|". */
export function cartLinesKey(cart: CartLike | null | undefined): string {
  const lines: Record<string, number> = {}
  for (const item of cart?.items ?? []) {
    if (!item.variant_id) continue
    lines[item.variant_id] = (lines[item.variant_id] ?? 0) + Number(item.quantity ?? 0)
  }
  return Object.entries(lines)
    .filter(([, q]) => q > 0)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([id, q]) => `${id}:${q}`)
    .join("|")
}

/** A quote is shown only while the cart still holds exactly the lines and the total it was priced for. */
export function tipIsCurrent(tip: CartTip | null | undefined, cart: CartLike | null | undefined): tip is CartTip {
  if (!tip || !cart || typeof cart.total !== "number" || !Number.isFinite(cart.total)) return false
  return tip.lines_key === cartLinesKey(cart) && (tip.cart_total_cents ?? tip.total_now_cents) === Math.round(cart.total * 100)
}

export const tipMoney = (cents: number) => {
  const whole = Math.abs(cents) % 100 === 0
  return `$${(Math.abs(cents) / 100).toFixed(whole ? 0 : 2)}`
}

/** "Add for $12. Your total goes up $3." The change is the whole difference in the total, shipping included. */
export function tipSentence(tip: CartTip): { price: string; effect: string } {
  const change = tip.total_change_cents
  const effect =
    change > 0 ? `Your total goes up ${tipMoney(change)}.` : change < 0 ? `Your total goes down ${tipMoney(change)}.` : "Your total stays the same."
  return { price: `Add for ${tipMoney(tip.price_cents)}.`, effect }
}
