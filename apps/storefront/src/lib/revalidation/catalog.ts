import { brandKey } from "../util/brand-slugs"
export type CatalogRef = { id: string; handle?: string }
export type CatalogChange = {
  products?: CatalogRef[]
  categories?: CatalogRef[]
  brands?: string[]
  categoryMetadata?: boolean
  all?: boolean
}
export type CatalogPlan = { tags: string[]; paths: string[] }

const token = /^[a-zA-Z0-9_-]{1,120}$/
const handle = /^[a-zA-Z0-9-]{1,120}$/

/** Only catalog identifiers are accepted, never caller-supplied tags or paths. */
export function parseChange(value: unknown): CatalogChange {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid catalog change")
  const body = value as Record<string, unknown>
  if (Object.keys(body).some((key) => !["products", "categories", "brands", "categoryMetadata", "all"].includes(key))) throw new Error("Invalid catalog change")
  for (const key of ["categoryMetadata", "all"]) {
    if (body[key] !== undefined && typeof body[key] !== "boolean") throw new Error("Invalid catalog change")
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
  if (!body.all && !body.categoryMetadata && !["products", "categories", "brands"].some((key) => Array.isArray(body[key]) && (body[key] as unknown[]).length)) throw new Error("Empty catalog change")
  return body as CatalogChange
}

/** The shared crawl feeds home rails, brands, menu search and the sitemap. */
export function catalogPlan(change: CatalogChange): CatalogPlan {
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
