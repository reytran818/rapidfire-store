import { createServer } from "node:http"
import { readFile } from "node:fs/promises"

// Verification only. Handles come from the shipped redirect map; all other data is
// synthetic, with no photos, potency, effects, lab facts or customer records.
export function createRedirectCatalog(redirects) {
  const targets = [...new Set(Object.values(redirects))].sort()
  const handles = (kind) => targets.flatMap((target) => {
    const match = new URL(target, "http://example.com").pathname.match(new RegExp(`^/us/${kind}/(.+)$`))
    return match ? [decodeURIComponent(match[1])] : []
  })
  const brands = handles("brands").map((slug, i) => ({ slug, name: `Verification brand ${i + 1}` }))
  const categories = handles("categories").map((handle, i) => ({
    id: `pcat_verify_${i}`, handle, name: `Verification category ${i + 1}`,
    description: "Synthetic catalog for redirect verification.", parent_category_id: null,
    parent_category: null, category_children: [], metadata: { brands },
  }))
  const products = handles("products").map((handle, i) => ({
    id: `prod_verify_${i}`, handle, title: `Verification product ${i + 1}`,
    description: "Synthetic catalog for redirect verification.", status: "published",
    created_at: "2020-01-01T00:00:00.000Z", thumbnail: null, images: [], options: [], metadata: {},
    categories: categories.length ? [categories[i % categories.length]] : [],
    strain_profile: { brands: brands.length ? [brands[i % brands.length].slug] : [] },
    variants: [{
      id: `variant_verify_${i}`, title: "Default", manage_inventory: true,
      allow_backorder: false, inventory_quantity: 10, metadata: {}, options: [], images: [],
      calculated_price: { calculated_amount: 10, original_amount: 10, currency_code: "usd" },
    }],
  }))
  const region = { id: "reg_verify_us", name: "Verification US", currency_code: "usd", countries: [{ iso_2: "us", iso_3: "usa", name: "UNITED STATES", display_name: "United States" }] }
  // Match both scalar queries and the SDK's indexed array syntax.
  const values = (query, key) => [...query].filter(([name]) => name === key || name.startsWith(`${key}[`)).map(([, value]) => value)
  const page = (rows, query, key) => {
    const offset = Math.max(0, Number(query.get("offset")) || 0)
    const limit = Math.max(1, Number(query.get("limit")) || 100)
    return { [key]: rows.slice(offset, offset + limit), count: rows.length, offset, limit }
  }
  const summary = {
    categories: categories.map((c) => ({ handle: c.handle, count: products.filter((p) => p.categories[0]?.id === c.id).length, available: products.filter((p) => p.categories[0]?.id === c.id).length })),
    brands: brands.map((b) => ({ slug: b.slug, count: products.filter((p) => p.strain_profile.brands.includes(b.slug)).length, available: products.filter((p) => p.strain_profile.brands.includes(b.slug)).length })),
    feelings: [], rails: [],
  }
  const publicResponses = new Map([
    ["/store/regions", { regions: [region], count: 1 }],
    [`/store/regions/${region.id}`, { region }],
    ["/store/catalog-summary", summary],
    ["/store/deals", { deals: [] }],
    ["/store/shop-info", { settings: {} }],
    ["/store/payment-providers", { payment_providers: [] }],
    ["/store/affiliates/config", { program_enabled: false, accept_applications: false }],
    ["/store/testimonials", { testimonials: [] }],
    ["/store/reviews", { summary: { count: 0, average: null, histogram: [0, 0, 0, 0, 0] }, reviews: [] }],
    ["/store/recommendations/also-bought", { items: [] }],
  ])
  return {
    respond(url, method) {
      if (!["GET", "HEAD"].includes(method)) return { status: 405, body: { message: "Verification catalog is read-only" } }
      const query = url.searchParams
      let body
      if (url.pathname === "/store/products") {
        const rows = products.filter((p) => ["handle", "id", "category_id"].every((key) => {
          const wanted = values(query, key)
          return !wanted.length || wanted.includes(key === "category_id" ? p.categories[0]?.id : p[key])
        }))
        body = page(rows, query, "products")
      } else if (url.pathname === "/store/catalog-cards") {
        const category = query.get("category_id")
        const rows = products.filter((p) => !category || p.categories[0]?.id === category)
        const offset = Math.max(0, Number(query.get("offset")) || 0)
        const limit = Math.max(1, Number(query.get("limit")) || 500)
        const cards = rows.slice(offset, offset + limit).map((p) => ({ ...p, categories: p.categories.map(({ id, handle, name }) => ({ id, handle, name })) }))
        body = { products: cards, count: rows.length, offset }
      } else if (url.pathname === "/store/product-categories") {
        body = page(categories.filter((c) => !query.has("handle") || c.handle === query.get("handle")), query, "product_categories")
      } else if (url.pathname === "/store/smart-search/brand-exists") {
        body = { exists: brands.some((b) => b.slug === query.get("slug")) }
      } else if (publicResponses.has(url.pathname)) {
        body = publicResponses.get(url.pathname)
      } else {
        return { status: 501, body: { message: "Unhandled verification catalog request" } }
      }
      return { status: 200, body }
    },
  }
}

export function catalogStubEnvironment(origin) {
  const url = new URL(origin)
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !/^12\d{3}$/.test(url.port) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Verification catalog needs a loopback lane origin (12000-12999)")
  }
  return {
    NEXT_PUBLIC_MEDUSA_BACKEND_URL: url.origin,
    MEDUSA_BACKEND_URL: url.origin,
    MEDUSA_BACKEND_URL_INTERNAL: url.origin,
    NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "pk_redirect_verification",
  }
}

export async function startRedirectCatalogStub({ port = Number(process.env.LANE_BACKEND_PORT ?? 12010), redirects } = {}) {
  const origin = `http://127.0.0.1:${port}`
  const env = catalogStubEnvironment(origin)
  const map = redirects ?? JSON.parse(await readFile(new URL("../src/lib/redirects/generated/redirects.json", import.meta.url), "utf8"))
  const catalog = createRedirectCatalog(map)
  const unhandled = new Set()
  const server = createServer((request, response) => {
    const url = new URL(request.url, origin)
    const { status, body } = catalog.respond(url, request.method)
    if (status !== 200) unhandled.add(`${request.method} ${url.pathname}`)
    response.writeHead(status, { "content-type": "application/json" })
    response.end(request.method === "HEAD" ? undefined : JSON.stringify(body))
  })
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", resolve)
  })
  return {
    env,
    assertHandled() {
      if (unhandled.size) throw new Error(`Unhandled verification catalog requests: ${[...unhandled].sort().join(", ")}`)
    },
    close() {
      server.closeAllConnections()
      return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    },
  }
}
