import { listCategoriesWithCounts } from "@lib/data/catalog"
import { listingForPage } from "@lib/data/catalog-query"
import { notFound, unstable_rethrow } from "next/navigation"
import { keepBriefly } from "@lib/util/keep-briefly"
import Hero from "@modules/layout/components/hero"
import StoreHero from "@modules/store/components/store-hero"
import CatalogBrowser from "@modules/store/components/catalog-browser"
import SkeletonListing from "@modules/skeletons/templates/skeleton-listing"
import { Suspense } from "react"

export default async function StoreTemplate({
  countryCode,
}: {
  countryCode: string
}) {
  const [initial, categories] = await Promise.all([
    listingForPage(countryCode, "all"),
    // The hero's category count is decoration: a failed summary read shows the plain title (speed lane).
    listCategoriesWithCounts(countryCode).catch(async (error) => {
      unstable_rethrow(error)
      await keepBriefly("store summary", { bounded: true }) // keep the fallback render 15 s, not 5 minutes (review fix2 finding 1)
      return null
    }),
  ])
  if (!initial) notFound()

  return (
    <div data-testid="category-container">
      <Suspense fallback={<Hero title="Shop all" />}>
        {/* No product count while the listing is unavailable (the browser loads it): catalog-query.ts queryListingPage. */}
        {initial.unavailable || initial.stale || !categories ? <Hero title="Shop all" /> : <StoreHero total={initial.total} categories={categories.length} />}
      </Suspense>
      <Suspense fallback={<SkeletonListing />}>
        <CatalogBrowser
          initial={initial}
          countryCode={countryCode}
          scope="all"
          facets={["feeling", "strain", "category", "tier", "format", "brand", "potency"]}
          searchable
        />
      </Suspense>
    </div>
  )
}
