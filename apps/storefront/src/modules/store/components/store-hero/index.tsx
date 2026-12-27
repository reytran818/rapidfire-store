"use client"

import { parseFilters, VIEWS } from "@lib/util/catalog-filters"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"

/** Hero of the all-products page; follows the `view` filter ("Sale", "New", ...). */
export default function StoreHero(_props: {
  total: number
  categories: number
}) {
  const view = parseFilters(
    new URLSearchParams(useSearchParams().toString()),
  ).view
  return (
    <section className="rf-catalog-hero rf-store-hero content-container" data-hero>
      <h1 className="font-display text-display font-semibold">
        {view ? VIEWS[view].title : "Shop all"}
      </h1>
    </section>
  )
}
