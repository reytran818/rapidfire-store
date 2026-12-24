import { z } from "@medusajs/framework/zod"
import { compareForList } from "./build"
import type { ForecastFlag, ForecastItem } from "./types"

// List filters for GET /admin/forecasting. Pure: the route passes the latest
// run's items and the parsed query.

export const VIEWS = [
  "all",
  "needs_reorder",
  "stockout_risk",
  "low_cover",
  "slow_movers",
  "dead_stock",
  "trending",
  "rising",
  "falling",
  "new",
  "lost_demand",
  "out_of_stock",
] as const
export type View = (typeof VIEWS)[number]

export const SORTS = ["priority", "cover", "rate", "qty", "value", "available", "title", "brand", "confidence"] as const

export const ListQuerySchema = z.object({
  view: z.enum(VIEWS).default("all"),
  brand: z.string().trim().max(120).optional(),
  category: z.string().trim().max(120).optional(),
  confidence: z.enum(["low", "medium", "high"]).optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(SORTS).default("priority"),
  order: z.enum(["asc", "desc"]).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).default(100),
})
export type ListQuery = z.infer<typeof ListQuerySchema>

const VIEW_FLAGS: Partial<Record<View, ForecastFlag[]>> = {
  needs_reorder: ["needs_reorder"],
  stockout_risk: ["stockout_risk"],
  low_cover: ["low_cover"],
  slow_movers: ["slow_mover"],
  dead_stock: ["dead_stock"],
  trending: ["rising", "falling"],
  rising: ["rising"],
  falling: ["falling"],
  new: ["new"],
  lost_demand: ["lost_demand"],
  out_of_stock: ["out_of_stock"],
}

/**
 * `waiting` is live back-in-stock requests per product id. Shoppers who asked to be told are lost demand, so in the
 * lost-demand view a product with any waiting request is listed even when it has no other lost-demand flag.
 */
export function matchesView(item: ForecastItem, view: View, waiting: Record<string, number> = {}): boolean {
  if (view === "lost_demand" && (waiting[item.product_id] ?? 0) > 0) return true
  const flags = VIEW_FLAGS[view]
  return !flags || flags.some((f) => item.flags.includes(f))
}

const CONF_RANK = { low: 0, medium: 1, high: 2 } as const

function sortValue(item: ForecastItem, sort: (typeof SORTS)[number]): number | string {
  switch (sort) {
    case "cover":
      return item.days_of_cover ?? Number.POSITIVE_INFINITY
    case "rate":
      return item.weekly_rate ?? -1
    case "qty":
      return item.suggested_qty
    case "value":
      return item.retail_value ?? 0
    case "available":
      return item.available
    case "title":
      return item.product_title.toLowerCase()
    case "brand":
      return (item.brand ?? "~").toLowerCase()
    case "confidence":
      return CONF_RANK[item.confidence]
    default:
      return 0
  }
}

const DEFAULT_ORDER: Record<(typeof SORTS)[number], "asc" | "desc"> = {
  priority: "asc",
  cover: "asc",
  rate: "desc",
  qty: "desc",
  value: "desc",
  available: "asc",
  title: "asc",
  brand: "asc",
  confidence: "desc",
}

export function filterItems(items: ForecastItem[], query: ListQuery, waiting: Record<string, number> = {}) {
  const q = query.q?.toLowerCase()
  const base = items.filter((item) => {
    if (query.brand) {
      if (query.brand === "none" ? item.brand_slug !== null : item.brand_slug !== query.brand) return false
    }
    if (query.category && item.category_id !== query.category) return false
    if (query.confidence && item.confidence !== query.confidence) return false
    if (q) {
      const hay = `${item.product_title} ${item.item_title} ${item.sku ?? ""} ${item.brand ?? ""}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  const views = Object.fromEntries(VIEWS.map((v) => [v, base.filter((i) => matchesView(i, v, waiting)).length])) as Record<View, number>
  const matched = base.filter((i) => matchesView(i, query.view, waiting))

  const order = query.order ?? DEFAULT_ORDER[query.sort]
  const dir = order === "asc" ? 1 : -1
  matched.sort((a, b) => {
    if (query.sort === "priority") return dir * compareForList(a, b)
    const va = sortValue(a, query.sort)
    const vb = sortValue(b, query.sort)
    if (va < vb) return -dir
    if (va > vb) return dir
    return compareForList(a, b)
  })

  return {
    items: matched.slice(query.offset, query.offset + query.limit),
    count: matched.length,
    views,
  }
}

/** Brand and category facets for the filter dropdowns. */
export function facets(items: ForecastItem[]) {
  const brands = new Map<string, { slug: string; name: string; count: number }>()
  const categories = new Map<string, { id: string; name: string; count: number }>()
  for (const i of items) {
    const slug = i.brand_slug ?? "none"
    const b = brands.get(slug) ?? { slug, name: i.brand ?? "No brand", count: 0 }
    b.count++
    brands.set(slug, b)
    if (i.category_id) {
      const c = categories.get(i.category_id) ?? { id: i.category_id, name: i.category_name ?? i.category_id, count: 0 }
      c.count++
      categories.set(i.category_id, c)
    }
  }
  const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name)
  return { brands: [...brands.values()].sort(byName), categories: [...categories.values()].sort(byName) }
}
