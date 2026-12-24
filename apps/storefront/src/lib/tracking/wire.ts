import type { TrackEvent, TrackItem } from "./types"

// Our events as first-party rows for POST /store/visitor-events (docs/analytics/schema.md). Pure. Each row
// carries the event key (`eid`) the vendor pixels also receive; an event with several items writes one row
// per item, the first with the shared key and the rest suffixed, because the store keeps one row per key.
// `sign_up` and `login` are written by the server from the auth token, never by a browser batch.

export type WireEvent = {
  type: string
  path: string
  eid: string
  landing?: boolean
  product_id?: string
  variant_id?: string
  order_id?: string
  quantity?: number
  results?: number
  p?: Record<string, string | number | boolean>
}

const clampQty = (n: number | undefined) => Math.min(99, Math.max(1, n ?? 1))
const ids = (i: { productId?: string | null; variantId?: string | null }) => ({
  ...(i.productId ? { product_id: i.productId } : {}),
  ...(i.variantId ? { variant_id: i.variantId } : {}),
})
const suffix = (eid: string, i: number) => (i === 0 ? eid : `${eid.slice(0, 36)}-${i}`)

function perItem(type: string, path: string, eid: string, items: TrackItem[]): WireEvent[] {
  return items
    .filter((i) => i.productId || i.variantId)
    .map((item, i) => ({ type, path, eid: suffix(eid, i), ...ids(item), quantity: clampQty(item.quantity) }))
}

/** The event key of an event: a purchase's is stable per order, so a reload never makes a second one. */
export function eventKeyFor(e: TrackEvent, random: () => string): string {
  if (e.type === "purchase") return `p-${e.orderId}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40)
  return random()
}

export function toWire(e: TrackEvent, path: string, eid: string, landing = false): WireEvent[] {
  const one = (extra: Omit<WireEvent, "type" | "path" | "eid"> = {}): WireEvent[] => [{ type: e.type, path, eid, ...extra }]
  switch (e.type) {
    case "page_view":
      return one(landing ? { landing: true } : {})
    case "product_view":
      return one({ product_id: e.item.productId })
    case "select_item":
      return one({ product_id: e.item.productId, p: { list: e.list } })
    case "search":
      return one({ results: e.results })
    case "add_to_cart":
    case "remove_from_cart":
      return perItem(e.type, path, eid, e.items)
    case "view_cart":
      return one({ p: { count: e.items.reduce((s, i) => s + clampQty(i.quantity), 0) } })
    case "begin_checkout":
      return one()
    case "add_shipping_info":
      return one(e.option ? { p: { option: e.option } } : {})
    case "add_payment_info":
    case "payment_method":
      return one({ p: { provider: e.provider } })
    case "purchase":
      return one({ order_id: e.orderId })
    case "view_item_list":
      return one({ p: { list: e.list } })
    case "view_promotion":
      return one({ p: { promo: e.promo, ...(e.count !== undefined ? { count: e.count } : {}) } })
    case "select_promotion":
      return one({ p: { promo: e.promo } })
    case "lead":
      return one({ p: { kind: e.kind } })
    case "contact":
      return one({ p: { channel: e.channel } })
    case "age_gate":
      return one({ p: { result: e.result } })
    case "address_set":
      return one({ p: { action: e.action } })
    case "product_sheet_open":
      return one({ product_id: e.productId })
    case "size_pick":
      return e.productId || e.variantId ? one(ids(e)) : []
    case "filter_used":
      return one({ p: { facet: e.facet, on: e.on } })
    case "sort_used":
      return one({ p: { sort: e.sort } })
    case "cart_open":
      return one(e.count !== undefined ? { p: { count: e.count } } : {})
    case "quantity_change":
      return one({ ...ids(e), p: { direction: e.direction } })
    case "promo_code":
      return one({ p: { ok: e.ok } })
    case "checkout_step":
      return one({ p: { step: e.step } })
    case "order_error":
      return one({ p: { kind: e.kind } })
    case "share":
      return one(e.method ? { p: { method: e.method } } : {})
    case "tab_bar":
      return one({ p: { tab: e.tab } })
    case "scroll_depth":
      return one({ p: { pct: e.pct } })
    case "sign_up":
    case "login":
      return []
  }
}
