import { toMedusaHandle } from "../../lib/convex-catalog-sync"

type Metadata = Record<string, unknown> | null
export type RedirectCategory = { id: string; handle?: string | null; is_active?: boolean; is_internal?: boolean; metadata?: Metadata }
export type RedirectProduct = { id: string; handle?: string | null; status?: string; metadata?: Metadata; categories?: RedirectCategory[]; sales_channels?: { id: string }[]; strain_profile?: { brands?: string[] } | null }
export type LegacyCatalog = {
  products: { legacy_id: string; slug: string; category_legacy_id?: string }[]
  categories: { legacy_id: string; slug: string }[]
}
export type RedirectHistory = Record<string, { legacy_id?: string; category_handle?: string; category_legacy_id?: string }>

const sorted = <T>(map: Record<string, T>) => Object.fromEntries(Object.entries(map).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
const segment = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9][a-z0-9_-]*$/i.test(value)
const slugOf = (item: { handle?: string | null; metadata?: Metadata }) => {
  const raw = item.metadata?.legacy_slug ?? item.metadata?.old_slug ?? item.metadata?.slug ?? item.handle
  return segment(raw) ? raw.toLowerCase() : undefined
}

export function buildRedirectMap(input: {
  products: RedirectProduct[]
  categories: RedirectCategory[]
  salesChannelIds: string[]
  previousHistory?: RedirectHistory
  legacyCatalog?: LegacyCatalog
}) {
  const redirects: Record<string, string> = {
    "/": "/us", "/lobby": "/us", "/lobby/products": "/us/store",
    "/lobby/category": "/us/store", "/lobby/brands": "/us/brands",
    "/lobby/deals": "/us/deals", "/lobby/strain-finder": "/us/store",
    "/lobby/membership": "/us",
  }
  const history: RedirectHistory = { ...(input.previousHistory ?? {}) }
  const liveCategories = new Set(input.categories.filter((c) => c.is_active && !c.is_internal && segment(c.handle)).map((c) => c.handle!))
  const categoryByLegacy = new Map(input.categories.filter((c) => typeof c.metadata?.legacy_id === "string").map((c) => [c.metadata!.legacy_id as string, c]))
  const productByLegacy = new Map<string, RedirectProduct>()
  for (const product of input.products) {
    const legacyId = product.metadata?.legacy_id
    if (typeof legacyId !== "string") continue
    if (productByLegacy.has(legacyId)) throw new Error("Duplicate product legacy id in redirect catalog")
    productByLegacy.set(legacyId, product)
  }
  const fallback = (handle?: string) => handle && liveCategories.has(handle) ? `/us/categories/${handle}` : "/us/store"
  const published = (p?: RedirectProduct) => p?.status === "published" && segment(p.handle) && p.sales_channels?.some((sc) => input.salesChannelIds.includes(sc.id))
  const productTarget = (p: RedirectProduct | undefined, categoryHandle?: string) => published(p) ? `/us/products/${p!.handle}` : fallback(categoryHandle)
  const addProduct = (slug: string, legacyId: string, categoryHandle?: string) => {
    const path = `/lobby/products/${slug}`
    if (history[path]?.legacy_id && history[path].legacy_id !== legacyId && redirects[path]) throw new Error("Ambiguous legacy product slug")
    const categoryLegacyId = input.categories.find((c) => c.handle === categoryHandle)?.metadata?.legacy_id
    history[path] = { legacy_id: legacyId, ...(categoryHandle ? { category_handle: categoryHandle } : {}), ...(typeof categoryLegacyId === "string" ? { category_legacy_id: categoryLegacyId } : {}) }
    redirects[path] = productTarget(productByLegacy.get(legacyId), categoryHandle)
  }
  let inferredSlugs = 0
  for (const p of productByLegacy.values()) {
    const slug = slugOf(p)
    if (!slug) continue
    if (!p.metadata?.legacy_slug && !p.metadata?.old_slug && !p.metadata?.slug) inferredSlugs++
    const categoryHandle = [...(p.categories ?? [])].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).find((c) => segment(c.handle) && liveCategories.has(c.handle))?.handle ?? undefined
    addProduct(slug, p.metadata!.legacy_id as string, categoryHandle)
    const normalized = toMedusaHandle(slug)
    if (normalized && normalized !== slug) addProduct(normalized, p.metadata!.legacy_id as string, categoryHandle)
    // The importer collapses the archive marker's double dash. Recover both spellings.
    if (/-archived-\d+$/.test(slug)) addProduct(slug.replace(/-+archived-/, "--archived-"), p.metadata!.legacy_id as string, categoryHandle)
  }
  for (const c of input.categories) {
    const slug = slugOf(c)
    if (!slug) continue
    const path = `/lobby/category/${slug}`
    history[path] = { ...(segment(c.handle) ? { category_handle: c.handle } : {}), ...(typeof c.metadata?.legacy_id === "string" ? { category_legacy_id: c.metadata.legacy_id } : {}) }
    redirects[path] = fallback(c.handle ?? undefined)
  }
  for (const c of input.legacyCatalog?.categories ?? []) {
    if (!segment(c.slug)) throw new Error("Invalid legacy category slug")
    const handle = categoryByLegacy.get(c.legacy_id)?.handle ?? undefined
    history[`/lobby/category/${c.slug}`] = { category_legacy_id: c.legacy_id, ...(handle ? { category_handle: handle } : {}) }
    redirects[`/lobby/category/${c.slug}`] = fallback(handle)
  }
  for (const p of input.legacyCatalog?.products ?? []) {
    if (!segment(p.slug)) throw new Error("Invalid legacy product slug")
    const current = productByLegacy.get(p.legacy_id)
    const handle = categoryByLegacy.get(p.category_legacy_id ?? "")?.handle ?? current?.categories?.find((c) => segment(c.handle) && liveCategories.has(c.handle))?.handle ?? undefined
    addProduct(p.slug.toLowerCase(), p.legacy_id, handle)
  }
  // Never replace a live base slug with a retired archive alias.
  for (const [path, record] of Object.entries(history)) {
    if (!/^\/lobby\/(products|category)\/[a-z0-9][a-z0-9_-]*$/i.test(path)) throw new Error("Invalid redirect history path")
    if (record.category_handle && !segment(record.category_handle)) throw new Error("Invalid redirect history category")
    const categoryHandle = (record.category_legacy_id ? categoryByLegacy.get(record.category_legacy_id)?.handle : record.category_handle) ?? undefined
    if (record.legacy_id) {
      redirects[path] = productTarget(productByLegacy.get(record.legacy_id), categoryHandle)
      const base = path.replace(/-+archived-\d+$/, "")
      if (base !== path && !history[base]) redirects[base] = fallback(categoryHandle)
    } else redirects[path] = fallback(categoryHandle)
  }
  const liveBrands = new Set<string>()
  const brands = new Set<string>()
  for (const p of input.products) {
    for (const brand of p.strain_profile?.brands ?? []) {
      if (!segment(brand)) continue
      brands.add(brand)
      if (published(p)) liveBrands.add(brand)
    }
  }
  for (const c of input.categories) {
    for (const brand of (Array.isArray(c.metadata?.brands) ? c.metadata.brands : []) as { slug?: string }[]) {
      if (segment(brand.slug)) brands.add(brand.slug)
    }
  }
  for (const brand of brands) redirects[`/lobby/brands?id=${brand}`] = liveBrands.has(brand) ? `/us/brands/${brand}` : "/us/brands"
  const result = sorted(redirects)
  return { redirects: result, history: sorted(history), counts: { total: Object.keys(result).length, products: Object.keys(result).filter((p) => p.startsWith("/lobby/products/")).length, categories: Object.keys(result).filter((p) => p.startsWith("/lobby/category/")).length, brands: brands.size, inferred_product_slugs: inferredSlugs, product_fallbacks: Object.entries(result).filter(([p, to]) => p.startsWith("/lobby/products/") && !to.startsWith("/us/products/")).length } }
}

export function renderNginxMap(redirects: Record<string, string>) {
  const entries = Object.entries(sorted(redirects)).map(([from, to]) => {
    if (!/^\/(?:lobby(?:\/[a-z0-9/_-]+)?(?:\?id=[a-z0-9_-]+)?)?$/i.test(from) || !/^\/us(?:\/[a-z0-9/_-]+)?$/i.test(to)) throw new Error("Unsafe nginx redirect entry")
    return `  "${from}" "${to}";`
  })
  return [
    "# Generated catalog redirects. Include in the nginx HTTP context.",
    "# The deploy layer supplies the final host and query allow-list. See CLAUDE.md.",
    "map $uri $rf_legacy_path {", "  default $uri;", '  ~*^(/lobby(?:/.*)?)/+$ $1;', "}",
    'map "$rf_legacy_path:$arg_id" $rf_legacy_key {', "  default $rf_legacy_path;",
    '  ~*^/lobby/brands:(.+)$ "/lobby/brands?id=$1";', "}",
    "map $rf_legacy_key $rf_legacy_redirect {", '  default "";', ...entries,
    '  ~*^/lobby/brands\\?id= "/us/brands";',
    '  ~*^/lobby/products/ "/us/store";',
    '  ~*^/lobby/category/ "/us/store";',
    '  ~*^/lobby/ "/us/store";', "}", "",
  ].join("\n")
}
