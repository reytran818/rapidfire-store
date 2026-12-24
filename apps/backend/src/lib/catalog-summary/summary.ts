import { catalogFeelings } from "../search/feelings"

export type SummaryProduct = {
  id: string
  created_at?: string | Date | null
  metadata?: Record<string, unknown> | null
  categories?: { handle: string }[] | null
  strain_profile?: { brands?: unknown[]; effects?: unknown; effects_source?: string } | null
  variants?: {
    id: string
    manage_inventory?: boolean
    allow_backorder?: boolean
    calculated_price?: { calculated_amount?: number | null; original_amount?: number | null } | null
  }[] | null
}
export type CatalogSummary = {
  categories: { handle: string; count: number; available: number }[]
  brands: { slug: string; count: number; available: number }[]
  feelings: { value: string; count: number; ai: boolean }[]
  rails: { key: string; count: number; ids: string[] }[]
}

/** A size has a price a cart can charge: Medusa returned a finite calculated amount (the storefront's `priceDisplay` rule). */
export const isPriced = (price: { calculated_amount?: number | null } | null | undefined): boolean =>
  typeof price?.calculated_amount === "number" && Number.isFinite(price.calculated_amount)

/** Exact aggregate counts and bounded tile identities. No prices, stock quantities or metadata leave this projection. */
export function summarizeCatalog(
  products: SummaryProduct[],
  availability: Record<string, number | null>,
  now: number,
  windowDays: number
): CatalogSummary {
  const categories = new Map<string, { handle: string; count: number; available: number }>()
  const brands = new Map<string, { slug: string; count: number; available: number }>()
  const feelings = new Map<string, { value: string; count: number; ai: boolean }>()
  const rails = new Map<string, { key: string; count: number; ids: string[] }>()
  const date = (p: SummaryProduct) => {
    const published = p.metadata?.published_at
    return typeof published === "string" && Number.isFinite(Date.parse(published))
      ? published : p.created_at instanceof Date ? p.created_at.toISOString() : p.created_at ? String(p.created_at) : ""
  }
  const rail = (key: string, id: string, available: boolean) => {
    const r = rails.get(key) ?? { key, count: 0, ids: [] }
    r.count++
    if (available && r.ids.length < 16) r.ids.push(id)
    rails.set(key, r)
  }
  // Same date ordering as storefront catalog items. Stable ties keep the product query's order.
  for (const p of [...products].sort((a, b) => date(b).localeCompare(date(a)))) {
    const variants = p.variants ?? []
    // A size can be bought when stock is not tracked, it may be backordered, or at least one unit is available.
    // Unknown managed stock is unavailable, and so is a product with no sizes at all (nothing to put in a cart).
    // A size with no calculated price is never purchasable: the storefront drops it, so it cannot be added to a cart.
    const purchasable = (v: NonNullable<SummaryProduct["variants"]>[number]) =>
      isPriced(v.calculated_price)
      && (!v.manage_inventory || Boolean(v.allow_backorder) || (availability[v.id] ?? 0) > 0)
    const available = variants.some(purchasable)
    // Every category the product belongs to counts it once, like the category listing does.
    for (const category of new Set((p.categories ?? []).flatMap((c) => (c?.handle ? [c.handle] : [])))) {
      const c = categories.get(category) ?? { handle: category, count: 0, available: 0 }
      c.count++
      c.available += Number(available)
      categories.set(category, c)
      rail(`category:${category}`, p.id, available)
    }
    const slugs = new Set((p.strain_profile?.brands ?? []).flatMap((b) => {
      const slug = typeof b === "string" ? b.trim().toLowerCase() : ""
      return /^[a-z0-9][a-z0-9-]{0,99}$/.test(slug) ? [slug] : []
    }))
    for (const slug of slugs) {
      const b = brands.get(slug) ?? { slug, count: 0, available: 0 }
      b.count++
      b.available += Number(available)
      brands.set(slug, b)
    }
    for (const value of catalogFeelings(p.strain_profile?.effects)) {
      const f = feelings.get(value) ?? { value, count: 0, ai: false }
      f.count++
      f.ai ||= p.strain_profile?.effects_source === "ai_suggested"
      feelings.set(value, f)
    }
    // The sale rail needs a discounted size that can be bought: a sold-out sale size beside a full-price size in stock is no sale.
    if (variants.some((v) => {
      const price = v.calculated_price
      return purchasable(v) && typeof price?.calculated_amount === "number" && Number.isFinite(price.calculated_amount)
        && typeof price.original_amount === "number" && Number.isFinite(price.original_amount)
        && price.original_amount > price.calculated_amount
    })) rail("sale", p.id, true)
    const listed = Date.parse(date(p))
    if (available && Number.isFinite(listed) && now - listed <= windowDays * 86_400_000) rail("new", p.id, true)
  }
  return { categories: [...categories.values()], brands: [...brands.values()], feelings: [...feelings.values()], rails: [...rails.values()] }
}
