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

// Keep the original selection wording for comparison with saved descriptions.
export function dealInstruction(deal: DealView) {
  const [first, second] = deal.variations
  if (!first) return null
  if (second) {
    if (deal.variations.length === 2 &&
      first.category_handle === "flower" && second.category_handle === "flower" &&
      first.total_units === 8 && first.unit_label === "1/8 oz" &&
      second.total_units === 4 && second.unit_label === "1/4 oz") {
      return { text: "Choose 8 × 1/8 oz or 4 × 1/4 oz.", original: "Pick 8 eighths or 4 quarters." }
    }
    return { text: "Pick a size. Then fill your bundle.", original: "Choose a bundle size, then pick your products." }
  }
  const count = first.total_units
  const items = count === 1 ? "item" : "items"
  const unit = `, ${first.unit_label} each.`
  const categories = first.category_handle ? [first.category_handle] : deal.category_handles
  if (categories.length === 1 && categories[0] === "flower") {
    return { text: `Choose ${count} flower ${items}${unit}`, original: `Pick ${count} flower products${unit}` }
  }
  if (categories.length === 1 && categories[0] === "extracts") {
    return { text: `Choose ${count} ${count === 1 ? "extract" : "extracts"}${unit}`, original: `Pick any ${count} extracts${unit}` }
  }
  if (categories.length === 2 && categories.includes("edibles") && categories.includes("pre-rolls")) {
    return { text: `Choose ${count} ${items}, all edibles or all pre-rolls${unit}`, original: `Pick ${count} edibles or pre-rolls${unit}` }
  }
  const ending = first.unit_label === "1 unit" ? "." : unit
  return { text: `Choose ${count} ${items}${ending}`, original: `Pick ${count} products${ending}` }
}
