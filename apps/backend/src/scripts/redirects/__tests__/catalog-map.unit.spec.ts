import { buildRedirectMap, renderNginxMap } from "../catalog-map"

const categories = [
  { id: "cat_flower", handle: "flower", is_active: true, is_internal: false, metadata: { legacy_id: "old_flower", brands: [{ slug: "brand-a" }, { slug: "empty-brand" }] } },
  { id: "cat_hidden", handle: "hidden", is_active: false, is_internal: false },
]
const products = [
  { id: "prod_live", handle: "new-handle", status: "published", metadata: { legacy_id: "old_live", legacy_slug: "old-handle" }, categories: [categories[0]], sales_channels: [{ id: "sc_store" }], strain_profile: { brands: ["brand-a"] } },
  { id: "prod_draft", handle: "retired-archived-123", status: "draft", metadata: { legacy_id: "old_draft" }, categories: [categories[0]], sales_channels: [{ id: "sc_store" }] },
]
const build = (input = {}) => buildRedirectMap({ products, categories, salesChannelIds: ["sc_store"], ...input })

it("maps preserved slugs and archived aliases straight to live destinations", () => {
  const { redirects } = build()
  expect(redirects["/lobby/products/old-handle"]).toBe("/us/products/new-handle")
  expect(redirects["/lobby/products/retired--archived-123"]).toBe("/us/categories/flower")
  expect(redirects["/lobby/products/retired"]).toBe("/us/categories/flower")
  expect(redirects["/lobby/category/flower"]).toBe("/us/categories/flower")
  expect(redirects["/lobby/brands?id=brand-a"]).toBe("/us/brands/brand-a")
  expect(redirects["/lobby/brands?id=empty-brand"]).toBe("/us/brands")
})

it("uses legacy ids to resolve a catalog-only manifest with original slugs", () => {
  const { redirects } = build({ legacyCatalog: { products: [{ legacy_id: "old_live", slug: "original", category_legacy_id: "old_flower" }, { legacy_id: "deleted", slug: "gone", category_legacy_id: "old_flower" }], categories: [{ legacy_id: "old_flower", slug: "old-flower" }] } })
  expect(redirects["/lobby/products/original"]).toBe("/us/products/new-handle")
  expect(redirects["/lobby/products/gone"]).toBe("/us/categories/flower")
  expect(redirects["/lobby/category/old-flower"]).toBe("/us/categories/flower")
})

it("retains old product category fallbacks after deletion and category removal", () => {
  const first = build()
  const next = build({ products: [], previousHistory: first.history })
  expect(next.redirects["/lobby/products/old-handle"]).toBe("/us/categories/flower")
  const removed = build({ products: [], categories: [], previousHistory: first.history })
  expect(removed.redirects["/lobby/products/old-handle"]).toBe("/us/store")
})

it("refuses unpublished or wrong-channel destinations and inactive categories", () => {
  const { redirects } = build({ products: [{ ...products[0], sales_channels: [{ id: "sc_other" }], categories: [categories[1]] }] })
  expect(redirects["/lobby/products/old-handle"]).toBe("/us/store")
  expect(redirects["/lobby/category/hidden"]).toBe("/us/store")
})

it("is deterministic, contains no chains and safely escapes nginx keys", () => {
  const first = build()
  const second = build({ products: [...products].reverse(), categories: [...categories].reverse() })
  expect(JSON.stringify(first)).toBe(JSON.stringify(second))
  for (const target of Object.values(first.redirects)) expect(first.redirects[target]).toBeUndefined()
  expect(renderNginxMap(first.redirects)).toContain('map $rf_legacy_key $rf_legacy_redirect {')
  expect(() => renderNginxMap({ '/lobby/"$evil': "/us" })).toThrow()
})

it("preserves a live base slug when an archived record uses the same name", () => {
  const { redirects } = build({ products: [...products, { ...products[0], id: "prod_retired", handle: "old-handle-archived-999", status: "draft", metadata: { legacy_id: "old_retired" } }] })
  expect(redirects["/lobby/products/old-handle"]).toBe("/us/products/new-handle")
})

it("retains archive base fallbacks and old categories across repeated generation", () => {
  const first = build()
  expect(build({ previousHistory: first.history })).toEqual(first)
  expect(build({ products: [], previousHistory: first.history }).redirects["/lobby/products/retired"]).toBe("/us/categories/flower")
})

it("rejects ambiguous legacy slug ownership instead of choosing by input order", () => {
  expect(() => build({ products: [...products, { ...products[0], id: "prod_conflict", metadata: { legacy_id: "conflict", legacy_slug: "old-handle" } }] })).toThrow("Ambiguous legacy product slug")
})

it("renders an HTTP-context include that defines its input key and unknown fallbacks", () => {
  const text = renderNginxMap(build().redirects)
  expect(text).toContain("map $uri $rf_legacy_path {")
  expect(text).toContain('map "$rf_legacy_path:$arg_id" $rf_legacy_key {')
  expect(text).toContain('~*^/lobby/products/ "/us/store";')
})

it("uses an active product category when another assigned category is hidden", () => {
  const { redirects } = build({ products: [{ ...products[1], categories: [{ ...categories[1], id: "cat_a" }, categories[0]] }] })
  expect(redirects["/lobby/products/retired--archived-123"]).toBe("/us/categories/flower")
})

it("retains category destinations by legacy id when category handles change", () => {
  const first = build()
  const renamed = { ...categories[0], handle: "flowers" }
  const next = build({ products: [], categories: [renamed], previousHistory: first.history })
  expect(next.redirects["/lobby/category/flower"]).toBe("/us/categories/flowers")
  expect(next.redirects["/lobby/products/old-handle"]).toBe("/us/categories/flowers")
})
