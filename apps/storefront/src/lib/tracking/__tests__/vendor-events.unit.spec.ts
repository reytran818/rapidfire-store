import type { TrackEvent } from "../types"
import { paymentType, vendorCalls } from "../vendor-events"

// Every vendor event carries the parameters its vendor requires, and the same event id as the first-party row.

const items = [
  { productId: "prod_1", variantId: "variant_1", title: "Thing", price: 20, quantity: 2 },
  { productId: "prod_2", variantId: "variant_2", title: "Other", price: 5, quantity: 1 },
]
const EID = "abcdef0123456789"

const names = (e: TrackEvent) => {
  const c = vendorCalls(e, EID)
  return { ga4: c.ga4.map((x) => x.name), meta: c.meta.map((x) => x.name), tiktok: c.tiktok.map((x) => x.name) }
}

describe("vendor event mapping", () => {
  it.each<[TrackEvent, { ga4: string[]; meta: string[]; tiktok: string[] }]>([
    [{ type: "view_item_list", list: "store" }, { ga4: ["view_item_list"], meta: [], tiktok: [] }],
    [{ type: "select_item", list: "store", item: { productId: "prod_1" } }, { ga4: ["select_item"], meta: [], tiktok: [] }],
    [{ type: "product_view", item: { productId: "prod_1", price: 20 }, currency: "usd" }, { ga4: ["view_item"], meta: ["ViewContent"], tiktok: ["ViewContent"] }],
    [{ type: "search", results: 3 }, { ga4: ["search"], meta: ["Search"], tiktok: ["Search"] }],
    [{ type: "add_to_cart", items }, { ga4: ["add_to_cart"], meta: ["AddToCart"], tiktok: ["AddToCart"] }],
    [{ type: "remove_from_cart", items }, { ga4: ["remove_from_cart"], meta: [], tiktok: [] }],
    [{ type: "view_cart", items }, { ga4: ["view_cart"], meta: [], tiktok: [] }],
    [{ type: "begin_checkout", items, value: 45 }, { ga4: ["begin_checkout"], meta: ["InitiateCheckout"], tiktok: ["InitiateCheckout"] }],
    [{ type: "add_shipping_info", items, option: "so_1" }, { ga4: ["add_shipping_info"], meta: [], tiktok: [] }],
    [{ type: "add_payment_info", items, provider: "pp_cashapp_default" }, { ga4: ["add_payment_info"], meta: ["AddPaymentInfo"], tiktok: ["AddPaymentInfo"] }],
    [{ type: "purchase", orderId: "order_1", displayId: 42, items, value: 45, currency: "usd" }, { ga4: ["purchase"], meta: ["Purchase"], tiktok: ["PlaceAnOrder", "CompletePayment"] }],
    [{ type: "view_promotion", promo: "deals" }, { ga4: ["view_promotion"], meta: [], tiktok: [] }],
    [{ type: "select_promotion", promo: "build-your-own-oz" }, { ga4: ["select_promotion"], meta: [], tiktok: [] }],
    [{ type: "sign_up" }, { ga4: ["sign_up"], meta: ["CompleteRegistration"], tiktok: ["CompleteRegistration"] }],
    [{ type: "login" }, { ga4: ["login"], meta: [], tiktok: [] }],
    [{ type: "lead", kind: "stock_alert" }, { ga4: ["generate_lead"], meta: ["Lead"], tiktok: [] }],
    [{ type: "contact", channel: "phone" }, { ga4: [], meta: ["Contact"], tiktok: ["Contact"] }],
    [{ type: "tab_bar", tab: "shop" }, { ga4: [], meta: [], tiktok: [] }],
    [{ type: "promo_code", ok: true }, { ga4: [], meta: [], tiktok: [] }],
  ])("%j", (event, expected) => {
    expect(names(event)).toEqual(expected)
  })

  it("commerce events carry value, currency and items/contents with ids", () => {
    const c = vendorCalls({ type: "add_to_cart", items, currency: "usd" }, EID)
    expect(c.ga4[0].params).toMatchObject({ value: 45, currency: "USD", items: [{ item_id: "prod_1", quantity: 2, price: 20 }, { item_id: "prod_2" }] })
    expect(c.meta[0].params).toMatchObject({ value: 45, currency: "USD", content_type: "product", content_ids: ["prod_1", "prod_2"] })
    expect(c.tiktok[0].params).toMatchObject({ value: 45, currency: "USD", contents: [{ content_id: "prod_1", quantity: 2 }, { content_id: "prod_2" }] })
  })

  it("purchase uses the public order number as transaction id and the shared event id everywhere", () => {
    const c = vendorCalls({ type: "purchase", orderId: "order_1", displayId: 42, items, value: 45, currency: "usd" }, EID)
    expect(c.ga4[0].params).toMatchObject({ transaction_id: "42", value: 45, currency: "USD", event_id: EID })
    expect(c.meta[0].eventId).toBe(EID)
    expect(c.tiktok[0].eventId).toBe(EID)
    // Two TikTok events need two ids.
    expect(c.tiktok[1].eventId).toBe(`${EID}-pay`)
  })

  it("every call of every event carries the event id", () => {
    for (const e of [{ type: "product_view", item: { productId: "p" } }, { type: "sign_up" }, { type: "lead", kind: "stock_alert" }] as TrackEvent[]) {
      const c = vendorCalls(e, EID)
      for (const call of [...c.ga4, ...c.meta, ...c.tiktok]) expect(call.eventId.startsWith(EID)).toBe(true)
    }
  })

  it("never sends search text or a raw payment provider", () => {
    const c = vendorCalls({ type: "search", results: 0 }, EID)
    expect(JSON.stringify(c)).not.toMatch(/search_term|query/)
    expect(paymentType("pp_cashapp_default")).toBe("cash_app")
    expect(paymentType("pp_crypto_default")).toBe("crypto")
    expect(paymentType("pp_octopay_native")).toBe("card")
    expect(JSON.stringify(vendorCalls({ type: "add_payment_info", items, provider: "pp_cashapp_default" }, EID))).not.toContain("pp_cashapp")
  })
})
