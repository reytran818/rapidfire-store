import type { SmartSearchFilters } from "@lib/data/smart-search"

/**
 * Turns the filters the backend applied into removable chips, and rebuilds a
 * query without one of them. The API takes only a query string (the rule parser
 * reads "indica flower under $40" into filters), so removing a chip means
 * writing the query again from the filters that remain: the shopper sees the
 * input change, and the new query reads back to the remaining filters.
 */
export type FilterChip = {
  /** Stable key, e.g. "strain:indica". */
  key: string
  label: string
  /** The query that applies every filter except this one. */
  without: string
}

const words = (slug: string) => slug.replace(/[-_]+/g, " ").trim()
const title = (slug: string) =>
  words(slug).replace(/\b[a-z]/g, (c) => c.toUpperCase())
const money = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`

const SORT_WORD: Record<string, { word: string; label: string }> = {
  popular: { word: "popular", label: "Popular" },
  newest: { word: "newest", label: "Newest" },
  price_asc: { word: "cheap", label: "Lowest price" },
  potency: { word: "strong", label: "Strongest" },
}

type Part = { key: string; label: string; token: string }

const parts = (f: SmartSearchFilters): Part[] => {
  const out: Part[] = []
  if (f.similar_to) {
    out.push({
      key: "similar",
      label: `Like ${f.similar_to.title}`,
      token: `like ${f.similar_to.title}`,
    })
  }
  f.categories.forEach((v) => out.push({ key: `category:${v}`, label: title(v), token: words(v) }))
  f.subcategories.forEach((v) =>
    out.push({ key: `subcategory:${v}`, label: title(v), token: words(v) })
  )
  f.strain_types.forEach((v) => out.push({ key: `strain:${v}`, label: title(v), token: v }))
  f.brands.forEach((v) => out.push({ key: `brand:${v}`, label: title(v), token: words(v) }))
  f.tiers.forEach((v) =>
    out.push({ key: `tier:${v}`, label: v.length <= 3 ? v.toUpperCase() : title(v), token: words(v) })
  )
  f.product_types.forEach((v) =>
    out.push({ key: `type:${v}`, label: title(v), token: words(v) })
  )
  const feelings = f.feelings ?? []
  feelings.forEach((v) => out.push({ key: `feeling:${v}`, label: title(v), token: words(v) }))
  f.sizes.forEach((v) => out.push({ key: `size:${v}`, label: v, token: v }))
  if (f.price_min !== null && f.price_max !== null) {
    out.push({
      key: "price",
      label: `${money(f.price_min)} to ${money(f.price_max)}`,
      token: `${money(f.price_min)}-${money(f.price_max)}`,
    })
  } else if (f.price_max !== null) {
    out.push({ key: "price", label: `Under ${money(f.price_max)}`, token: `under ${money(f.price_max)}` })
  } else if (f.price_min !== null) {
    out.push({ key: "price", label: `Over ${money(f.price_min)}`, token: `over ${money(f.price_min)}` })
  }
  if (f.in_stock) out.push({ key: "stock", label: "In stock", token: "in stock" })
  const sort = SORT_WORD[f.sort]
  if (sort) out.push({ key: "sort", label: sort.label, token: sort.word })
  return out
}

export function filterChips(filters: SmartSearchFilters): FilterChip[] {
  const all = parts(filters)
  return all.map((chip) => ({
    key: chip.key,
    label: chip.label,
    without: [
      filters.text,
      ...all.filter((p) => p.key !== chip.key).map((p) => p.token),
    ]
      .filter(Boolean)
      .join(" ")
      .trim(),
  }))
}
