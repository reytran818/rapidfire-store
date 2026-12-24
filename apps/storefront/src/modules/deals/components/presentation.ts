import type { BuilderProduct, DealView } from "@lib/data/deals"
import { prettifySlug } from "@lib/util/strain"

export type DealFilters = {
  search: string
  brand: string
  category: string
  sort: "name" | "price-asc" | "price-desc"
}

export function brandLabel(slug: string, names: Record<string, string>) {
  const name = names[slug]
  return typeof name === "string" ? name : prettifySlug(slug)
}

export function filterDealProducts<Product extends BuilderProduct>(
  products: Product[],
  { search, brand, category, sort }: DealFilters,
  names: Record<string, string>
) {
  const query = search.trim().toLowerCase()
  return products.filter((product) =>
    (!category || product.category_handle === category) &&
    (!brand || product.brands.includes(brand)) &&
    (!query || product.title.toLowerCase().includes(query) || product.brands.some((slug) =>
      slug.toLowerCase().includes(query) || brandLabel(slug, names).toLowerCase().includes(query)
    ))
  ).sort((a, b) => {
    if (sort !== "name" && a.unit_cents !== b.unit_cents) {
      return sort === "price-asc" ? a.unit_cents - b.unit_cents : b.unit_cents - a.unit_cents
    }
    return a.title.localeCompare(b.title) || a.product_id.localeCompare(b.product_id)
  })
}

export function dealCategoryName(handle: string) {
  return handle === "pre-rolls" ? "Pre-rolls" : prettifySlug(handle)
}

export function dealInstruction(deal: DealView) {
  const [first, second] = deal.variations
  if (!first) return null
  if (second) {
    if (deal.variations.length === 2 &&
      first.category_handle === "flower" && second.category_handle === "flower" &&
      first.total_units === 8 && first.unit_label === "1/8 oz" &&
      second.total_units === 4 && second.unit_label === "1/4 oz") {
      return "Pick 8 eighths or 4 quarters."
    }
    return "Choose a bundle size, then pick your products."
  }
  const categories = first.category_handle ? [first.category_handle] : deal.category_handles
  if (categories.length === 1 && categories[0] === "flower") {
    return `Pick ${first.total_units} flower products, ${first.unit_label} each.`
  }
  if (categories.length === 1 && categories[0] === "extracts") {
    return `Pick any ${first.total_units} extracts, ${first.unit_label} each.`
  }
  if (categories.length === 2 && categories.includes("edibles") && categories.includes("pre-rolls")) {
    return `Pick ${first.total_units} edibles or pre-rolls, ${first.unit_label} each.`
  }
  return first.unit_label === "1 unit"
    ? `Pick ${first.total_units} products.`
    : `Pick ${first.total_units} products, ${first.unit_label} each.`
}
