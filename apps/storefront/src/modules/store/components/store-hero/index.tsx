"use client"

import { parseFilters, VIEWS } from "@lib/util/catalog-filters"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"

/** Hero of the all-products page; follows the `view` filter ("Sale", "New", ...). */
export default function StoreHero({
  total,
  categories,
}: {
  total: number
  categories: number
}) {
  const view = parseFilters(
    new URLSearchParams(useSearchParams().toString()),
  ).view
  return (
    <section className="rf-catalog-hero rf-store-hero content-container" data-hero>
      <h1 className="font-display text-display font-semibold">
        {view ? VIEWS[view].title : "Products"}
      </h1>
      <p className="mt-3 text-note text-fg-muted">
        {total} products in {categories} categories.
      </p>
    </section>
  )
}
