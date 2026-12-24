import type { TrackEvent, TrackItem } from "./types"

// The vendor mapping of our events (docs/analytics/events.md): GA4 recommended events, Meta Pixel standard
// events and TikTok Pixel standard events, each with the parameters the vendor requires (ids, value,
// currency, items / contents) and the SAME event id the first-party store keeps (`eid`), so a vendor's
// server-side de-duplication and our own table agree. Pure: the pixels chunk sends what this returns.
// Never sent: search text, promo code text, an email, name, address, phone or payment detail.

export type VendorCall = { name: string; params: Record<string, unknown>; eventId: string }
export type VendorCalls = { ga4: VendorCall[]; meta: VendorCall[]; tiktok: VendorCall[] }

const money = (n: number | null | undefined) => Math.round((Number(n) || 0) * 100) / 100
const upper = (c?: string | null) => (c || "USD").toUpperCase().slice(0, 3)
const qty = (i: TrackItem) => Math.max(1, i.quantity ?? 1)
const itemId = (i: TrackItem) => String(i.productId ?? i.variantId ?? "")
const total = (items: TrackItem[]) => money(items.reduce((s, i) => s + (i.price ?? 0) * qty(i), 0))
const count = (items: TrackItem[]) => items.reduce((s, i) => s + qty(i), 0)

/** A payment provider id as a plain method name for the vendors (never an account or card detail). */
export function paymentType(provider: string): string {
  if (provider.startsWith("pp_cashapp")) return "cash_app"
  if (provider.startsWith("pp_crypto")) return "crypto"
  if (provider.startsWith("pp_octopay") || provider.startsWith("pp_stripe")) return "card"
  if (provider.startsWith("pp_system")) return "test"
  return "other"
}

const gaItems = (list: TrackItem[]) =>
  list.map((i) => ({ item_id: itemId(i), item_name: i.title ?? undefined, price: money(i.price), quantity: qty(i) }))
const metaContents = (list: TrackItem[]) => list.map((i) => ({ id: itemId(i), quantity: qty(i), item_price: money(i.price) }))
const ttContents = (list: TrackItem[]) =>
  list.map((i) => ({ content_id: itemId(i), content_type: "product", content_name: i.title ?? undefined, quantity: qty(i), price: money(i.price) }))

/** The calls each vendor receives for one event; empty lists for first-party-only events. */
export function vendorCalls(e: TrackEvent, eid: string): VendorCalls {
  const out: VendorCalls = { ga4: [], meta: [], tiktok: [] }
  const ga = (name: string, params: Record<string, unknown>) => out.ga4.push({ name, params: { ...params, event_id: eid }, eventId: eid })
  const fb = (name: string, params: Record<string, unknown>) => out.meta.push({ name, params, eventId: eid })
  const tt = (name: string, params: Record<string, unknown>, eventId = eid) => out.tiktok.push({ name, params, eventId })
  const cart = (items: TrackItem[], value: number | null | undefined, currency: string | null | undefined) => ({
    value: value ?? total(items),
    currency: upper(currency),
  })

  switch (e.type) {
    case "view_item_list":
      ga("view_item_list", { item_list_id: e.list, item_list_name: e.list })
      break
    case "select_item":
      ga("select_item", { item_list_id: e.list, item_list_name: e.list, items: gaItems([e.item]) })
      break
    case "product_view": {
      const v = { value: money(e.item.price), currency: upper(e.currency) }
      ga("view_item", { ...v, items: gaItems([e.item]) })
      fb("ViewContent", { content_ids: [itemId(e.item)], content_type: "product", content_name: e.item.title ?? undefined, contents: metaContents([e.item]), ...v })
      tt("ViewContent", { contents: ttContents([e.item]), content_type: "product", ...v })
      break
    }
    case "search":
      // The search text is never sent (privacy rule): only that a search happened.
      ga("search", {})
      fb("Search", { content_type: "product" })
      tt("Search", { content_type: "product" })
      break
    case "add_to_cart": {
      const v = cart(e.items, e.value, e.currency)
      ga("add_to_cart", { ...v, items: gaItems(e.items) })
      fb("AddToCart", { content_ids: e.items.map(itemId), content_type: "product", contents: metaContents(e.items), ...v })
      tt("AddToCart", { contents: ttContents(e.items), content_type: "product", ...v })
      break
    }
    case "remove_from_cart":
      ga("remove_from_cart", { ...cart(e.items, e.value, e.currency), items: gaItems(e.items) })
      break
    case "view_cart":
      ga("view_cart", { ...cart(e.items, e.value, e.currency), items: gaItems(e.items) })
      break
    case "begin_checkout": {
      const v = cart(e.items, e.value, e.currency)
      ga("begin_checkout", { ...v, items: gaItems(e.items) })
      fb("InitiateCheckout", { content_ids: e.items.map(itemId), content_type: "product", contents: metaContents(e.items), num_items: count(e.items), ...v })
      tt("InitiateCheckout", { contents: ttContents(e.items), content_type: "product", ...v })
      break
    }
    case "add_shipping_info":
      ga("add_shipping_info", { ...cart(e.items, e.value, e.currency), shipping_tier: e.option ?? undefined, items: gaItems(e.items) })
      break
    case "add_payment_info": {
      const v = cart(e.items, e.value, e.currency)
      ga("add_payment_info", { ...v, payment_type: paymentType(e.provider), items: gaItems(e.items) })
      fb("AddPaymentInfo", { content_ids: e.items.map(itemId), content_type: "product", contents: metaContents(e.items), ...v })
      tt("AddPaymentInfo", { contents: ttContents(e.items), content_type: "product", ...v })
      break
    }
    case "purchase": {
      const v = { value: money(e.value), currency: upper(e.currency) }
      ga("purchase", { transaction_id: String(e.displayId ?? e.orderId), ...v, items: gaItems(e.items) })
      fb("Purchase", { content_ids: e.items.map(itemId), content_type: "product", contents: metaContents(e.items), num_items: count(e.items), ...v })
      // PlaceAnOrder when the order is placed; CompletePayment kept for the existing TikTok setup. A Cash App
      // order is placed before staff confirm payment (docs/analytics/events.md).
      tt("PlaceAnOrder", { contents: ttContents(e.items), content_type: "product", ...v })
      tt("CompletePayment", { contents: ttContents(e.items), content_type: "product", ...v }, `${eid}-pay`.slice(0, 40))
      break
    }
    case "view_promotion":
      ga("view_promotion", { promotion_id: e.promo, promotion_name: e.promo })
      break
    case "select_promotion":
      ga("select_promotion", { promotion_id: e.promo, promotion_name: e.promo })
      break
    case "sign_up":
      ga("sign_up", { method: "email" })
      fb("CompleteRegistration", { status: true })
      tt("CompleteRegistration", {})
      break
    case "login":
      ga("login", { method: "email" })
      break
    case "lead":
      ga("generate_lead", { lead_source: e.kind })
      fb("Lead", { content_category: e.kind })
      break
    case "contact":
      fb("Contact", { content_category: e.channel })
      tt("Contact", { content_type: e.channel })
      break
    default:
      break
  }
  return out
}

/** Events the ad pixels see at all (page views are sent separately). */
export const hasVendorCalls = (e: TrackEvent) => {
  const c = vendorCalls(e, "x")
  return c.ga4.length + c.meta.length + c.tiktok.length > 0
}
