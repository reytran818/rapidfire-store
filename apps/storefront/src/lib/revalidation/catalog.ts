import { brandKey } from "../util/brand-slugs"
export type CatalogRef = { id: string; handle?: string }
export type CatalogChange = {
  products?: CatalogRef[]
  categories?: CatalogRef[]
  brands?: string[]
  categoryMetadata?: boolean
  all?: boolean
  /** Parts of the shop that read Admin > Shop settings: contact details, the New window, dashboard blocks, order minimum, rewards on or off. */
  shopSettings?: ShopSettingsKind[]
}
export const SHOP_SETTINGS_KINDS = ["contact", "new_window", "dashboard", "order_minimum", "rewards"] as const
export type ShopSettingsKind = (typeof SHOP_SETTINGS_KINDS)[number]
export type CatalogPlan = { tags: string[]; paths: string[] }

const token = /^[a-zA-Z0-9_-]{1,120}$/
const handle = /^[a-zA-Z0-9-]{1,120}$/

/** Only catalog identifiers are accepted, never caller-supplied tags or paths. */
export function parseChange(value: unknown): CatalogChange {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid catalog change")
  const body = value as Record<string, unknown>
  if (Object.keys(body).some((key) => !["products", "categories", "brands", "categoryMetadata", "all", "shopSettings"].includes(key))) throw new Error("Invalid catalog change")
  for (const key of ["categoryMetadata", "all"]) {
    if (body[key] !== undefined && typeof body[key] !== "boolean") throw new Error("Invalid catalog change")
  }
  if (body.shopSettings !== undefined) {
    const kinds = body.shopSettings
    if (!Array.isArray(kinds) || kinds.length > SHOP_SETTINGS_KINDS.length || kinds.some((k) => !(SHOP_SETTINGS_KINDS as readonly string[]).includes(k as string))) throw new Error("Invalid catalog change")
  }
  for (const key of ["products", "categories", "brands"]) {
    const list = body[key]
    if (list === undefined) continue
    if (!Array.isArray(list) || list.length > 50) throw new Error("Invalid catalog change")
    for (const ref of list) {
      if (key === "brands") {
        if (typeof ref !== "string") throw new Error("Invalid catalog change")
      } else if (!ref || typeof ref !== "object" || typeof ref.id !== "string" || !token.test(ref.id) || (ref.handle !== undefined && (typeof ref.handle !== "string" || !handle.test(ref.handle))) || Object.keys(ref).some((k) => !["id", "handle"].includes(k))) {
        throw new Error("Invalid catalog change")
      }
    }
  }
  // Brand pages live at lowercase slugs only (the gate refuses others): fold the case, drop what has no page.
  if (Array.isArray(body.brands)) body.brands = (body.brands as string[]).map(brandKey).filter((b): b is string => !!b)
  if (!body.all && !body.categoryMetadata && !(Array.isArray(body.shopSettings) && body.shopSettings.length) && !["products", "categories", "brands"].some((key) => Array.isArray(body[key]) && (body[key] as unknown[]).length)) throw new Error("Empty catalog change")
  return body as CatalogChange
}

/** True when the change names shop settings and nothing in the catalog: it must not sweep the catalog. */
export function isShopSettingsOnly(change: CatalogChange): boolean {
  return !!change.shopSettings?.length && !change.all && !change.categoryMetadata
    && !["products", "categories", "brands"].some((key) => (change[key as "products" | "categories" | "brands"] ?? []).length)
}

// The public pages a kind shows. The `shop-settings` data tag already refreshes every page that read the setting on the
// origin; these are the edge copies to purge. Contact details sit in the footer of every public page: the main pages are
// purged, the rest (product, category, brand, legal) follow within their 5 minute edge lifetime. Not edge cached, so no path:
// the dashboard, the cart and the checkout.
const SHOP_SETTINGS_PATHS: Record<ShopSettingsKind, string[]> = {
  contact: ["/[countryCode]", "/[countryCode]/store", "/[countryCode]/brands", "/[countryCode]/deals", "/[countryCode]/help", "/[countryCode]/about"],
  new_window: ["/[countryCode]", "/[countryCode]/store"],
  dashboard: [],
  order_minimum: ["/[countryCode]/help"],
  rewards: ["/[countryCode]/help"],
}

/** The plan for shop settings alone: one tag and the few pages that show them. */
export function shopSettingsPlan(kinds: readonly ShopSettingsKind[]): CatalogPlan {
  const paths = new Set<string>()
  for (const kind of kinds) for (const path of SHOP_SETTINGS_PATHS[kind] ?? []) paths.add(path)
  return { tags: ["shop-settings"], paths: Array.from(paths) }
}

/** The shared crawl feeds home rails, brands, menu search and the sitemap. */
export function catalogPlan(change: CatalogChange): CatalogPlan {
  if (isShopSettingsOnly(change)) return shopSettingsPlan(change.shopSettings ?? [])
  const tags = new Set(["catalog:list", "recommendations", "home", "search-snapshot", "sitemap"])
  // /deals: its lead photo tray shows product photos read under catalog:list (audit 8, finding 4).
  const paths = new Set(["/[countryCode]", "/[countryCode]/store", "/[countryCode]/brands", "/[countryCode]/search", "/[countryCode]/deals", "/sitemap.xml"])
  for (const ref of change.products ?? []) {
    tags.add(`product:${ref.id}`)
    if (ref.handle) {
      tags.add(`product-handle:${ref.handle}`)
      paths.add(`/[countryCode]/products/${ref.handle}`)
      paths.add(`/api/product-detail/${ref.handle}`)
    }
  }
  for (const ref of change.categories ?? []) {
    tags.add(`category:${ref.id}`)
    if (ref.handle) {
      tags.add(`category-handle:${ref.handle}`)
      paths.add(`/[countryCode]/categories/${ref.handle}`)
      paths.add(`/[countryCode]/categories/${ref.handle}/[tier]`)
    }
  }
  for (const slug of change.brands ?? []) {
    tags.add(`brand:${slug}`)
    paths.add(`/[countryCode]/brands/${slug}`)
  }
  if (change.categoryMetadata || change.all) tags.add("categories")
  if (change.all) {
    tags.add("catalog:all")
    tags.add("deals")
    for (const path of ["products/[handle]", "categories/[...category]", "brands/[slug]", "deals"]) paths.add(`/[countryCode]/${path}`)
    paths.add("/api/product-detail/[handle]")
  }
  if (change.shopSettings?.length) {
    const extra = shopSettingsPlan(change.shopSettings)
    for (const tag of extra.tags) tags.add(tag)
    for (const path of extra.paths) paths.add(path)
  }
  return { tags: Array.from(tags), paths: Array.from(paths) }
}

export function productQueryTags(query: { id?: string | string[]; handle?: string | string[]; category_id?: string | string[] }): string[] {
  const tags = ["catalog:all"]
  for (const [key, prefix] of [["id", "product"], ["handle", "product-handle"], ["category_id", "category"]] as const) {
    const value = query[key]
    for (const id of value ? (Array.isArray(value) ? value : [value]) : []) tags.push(`${prefix}:${id}`)
  }
  if (tags.length === 1) tags.push("catalog:list")
  return tags
}
