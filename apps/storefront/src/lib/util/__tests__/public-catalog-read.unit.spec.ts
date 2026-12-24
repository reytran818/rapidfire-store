import { isPublicCatalogRead } from "../public-catalog-read"

// Review round 2, finding 2: only public catalog operations take the render budget; default deny for everything else.

const cached = { cache: "force-cache", next: { revalidate: 300, tags: ["catalog:all"] } }

it.each([
  ["/store/products", {}],
  ["/store/products?handle=a-product", {}],
  ["/store/product-categories", { query: { handle: "flower" } }],
  ["/store/regions", {}],
  ["/store/regions/reg_1", {}],
  ["/store/catalog-summary", {}],
  ["/store/deals", {}],
  ["/store/reviews", { query: { product_id: "prod_1" } }],
  ["/store/testimonials", {}],
  ["/store/payment-providers", { query: { region_id: "reg_1" } }],
  ["/store/affiliates/config", {}],
  ["/store/crypto/options", {}],
])("bounds the public catalog read %s", (path, extra) => {
  expect(isPublicCatalogRead(path, { method: "GET", ...cached, ...extra })).toBe(true)
})

it.each([
  ["the signed-in account", "/store/customers/me", { headers: { authorization: "Bearer t" } }],
  ["the account even without its header", "/store/customers/me", {}],
  ["an order", "/store/orders/order_1", { headers: { authorization: "Bearer t" } }],
  ["order tracking", "/store/orders/order_1/tracking", {}],
  ["a cart's shipping options", "/store/shipping-options", { query: { cart_id: "cart_1" } }],
  ["products priced for a signed-in shopper", "/store/products", { headers: { Authorization: "Bearer t" } }],
  ["a read carrying cookies", "/store/products", { headers: { cookie: "a=b" } }],
  ["a cart-scoped product read", "/store/products?cart_id=cart_1", {}],
  ["review eligibility", "/store/reviews/eligibility", {}],
  ["a cart", "/store/carts/cart_1", {}],
])("leaves %s alone", (_label, path, extra) => {
  expect(isPublicCatalogRead(path, { method: "GET", ...cached, ...(extra as object) })).toBe(false)
})

it("leaves uncached reads and writes alone", () => {
  expect(isPublicCatalogRead("/store/products", { method: "GET", cache: "no-store" })).toBe(false)
  expect(isPublicCatalogRead("/store/products", { method: "GET" })).toBe(false)
  expect(isPublicCatalogRead("/store/deals", { method: "POST", ...cached })).toBe(false)
})

it("reads Headers objects too", () => {
  const headers = new Headers({ Authorization: "Bearer t" })
  expect(isPublicCatalogRead("/store/products", { method: "GET", ...cached, headers })).toBe(false)
})

it("treats the lean listing read as public, and only its exact path", () => {
  const init = { method: "GET", cache: "force-cache", next: { revalidate: 60, tags: ["catalog:all"] }, query: { region_id: "reg_1" } }
  expect(isPublicCatalogRead("/store/catalog-cards", init)).toBe(true)
  expect(isPublicCatalogRead("/store/catalog-cards/extra", init)).toBe(false)
  expect(isPublicCatalogRead("/store/catalog-cards", { ...init, headers: { authorization: "Bearer x" } })).toBe(false)
})
