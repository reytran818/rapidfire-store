import { photoStatus, sizeHasPrice, stockByVariant, type SizeStock } from "./rules"

// Catalog health: what is missing from each product of one status (published by default; draft for readiness), in one place. Pure (no Medusa, no database).
// Every rule is decided in ./rules.ts, shared with the publish checklist, the Lab data page and the Low stock page:
// the certificate rule and the lab-applicability rule come in with the product (productRuleFacts), not from here.

export { stockByVariant }
export type { SizeStock }

export const HEALTH_FLAGS = [
  "no_thumbnail",
  "image_missing_alt",
  "no_sizes",
  "size_missing_price",
  "size_no_stock",
  "size_no_stock_level",
  "size_pool_short",
  "no_brand",
  "no_category",
  "lab_not_certificate_backed",
  "effects_ai_suggested",
  "not_in_sales_channel",
  "no_description",
] as const
export type HealthFlag = (typeof HEALTH_FLAGS)[number]

export const HEALTH_STATUSES = ["published", "draft", "proposed", "rejected"] as const
export type HealthStatus = (typeof HEALTH_STATUSES)[number]

export type HealthProduct = {
  id: string
  handle: string
  title: string
  status: string | null
  thumbnail: string | null
  images: Array<{ url: string; alt: string | null }>
  brand: string | null
  category_count: number
  variants: Array<{ id: string; title: string; usd_price: number | null; stock: SizeStock }>
  // Lab data does not apply to merch and accessories.
  lab_applicable: boolean
  coa_backed: boolean
  effects_ai_suggested: boolean
  has_description: boolean
  /** In the store's sales channel; null when it could not be read (never flags). */
  in_sales_channel: boolean | null
}

export type HealthItem = {
  product_id: string
  handle: string
  title: string
  status: string | null
  flags: HealthFlag[]
  /** Sizes behind a size flag, so staff see which one. */
  sizes: Array<{ variant_id: string; title: string; flags: Array<"size_missing_price" | "size_no_stock" | "size_no_stock_level" | "size_pool_short"> }>
}

export type HealthReport = {
  counts: { published: number; draft: number; proposed: number; rejected: number; other: number; total: number }
  /** The status the flags were judged for (default published; draft is the readiness view). */
  status: HealthStatus
  checked: number
  with_issues: number
  /** Published products, whichever status was judged. `published_with_issues` is null unless published was judged. */
  published_checked: number
  published_with_issues: number | null
  summary: Record<HealthFlag, number>
  items: HealthItem[]
}

export function evaluateCatalogHealth(products: HealthProduct[], options: { status?: HealthStatus } = {}): HealthReport {
  const status = options.status ?? "published"
  const counts = { published: 0, draft: 0, proposed: 0, rejected: 0, other: 0, total: products.length }
  for (const p of products) {
    if (p.status === "published" || p.status === "draft" || p.status === "proposed" || p.status === "rejected") counts[p.status] += 1
    else counts.other += 1
  }
  const summary = Object.fromEntries(HEALTH_FLAGS.map((f) => [f, 0])) as Record<HealthFlag, number>
  const items: HealthItem[] = []
  const judged = products.filter((p) => p.status === status)
  for (const p of judged) {
    const flags = new Set<HealthFlag>()
    const photo = photoStatus(p)
    if (!photo.has_thumbnail) flags.add("no_thumbnail")
    if (photo.images_without_alt > 0) flags.add("image_missing_alt")
    if (!p.brand?.trim()) flags.add("no_brand")
    if (p.category_count === 0) flags.add("no_category")
    if (p.lab_applicable && !p.coa_backed) flags.add("lab_not_certificate_backed")
    if (p.lab_applicable && p.effects_ai_suggested) flags.add("effects_ai_suggested")
    if (p.variants.length === 0) flags.add("no_sizes")
    if (p.in_sales_channel === false) flags.add("not_in_sales_channel")
    if (!p.has_description) flags.add("no_description")
    const sizes: HealthItem["sizes"] = []
    for (const v of p.variants) {
      const sizeFlags: HealthItem["sizes"][number]["flags"] = []
      if (!sizeHasPrice(v.usd_price)) sizeFlags.push("size_missing_price")
      if (v.stock === "none") sizeFlags.push("size_no_stock")
      if (v.stock === "short") sizeFlags.push("size_pool_short")
      if (v.stock === "no_level") sizeFlags.push("size_no_stock_level")
      if (sizeFlags.length) {
        sizes.push({ variant_id: v.id, title: v.title, flags: sizeFlags })
        sizeFlags.forEach((f) => flags.add(f))
      }
    }
    const ordered = HEALTH_FLAGS.filter((f) => flags.has(f))
    ordered.forEach((f) => (summary[f] += 1))
    if (ordered.length) items.push({ product_id: p.id, handle: p.handle, title: p.title, status: p.status, flags: ordered, sizes })
  }
  items.sort((a, b) => b.flags.length - a.flags.length || a.title.localeCompare(b.title) || a.handle.localeCompare(b.handle))
  return {
    counts,
    status,
    checked: judged.length,
    with_issues: items.length,
    published_checked: counts.published,
    published_with_issues: status === "published" ? items.length : null,
    summary,
    items,
  }
}
