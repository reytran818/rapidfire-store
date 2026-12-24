import { CatalogCategory, getCatalogMeta, getCatalogSummary, listCategoriesWithCounts } from "@lib/data/catalog"
import { listingForPage, queryTierViewOrNone, scopedCatalog } from "@lib/data/catalog-query"
import { parseScope, type CatalogScope } from "@lib/util/catalog-page"
import { tierDescription } from "@lib/util/tier-descriptions"
import { listDeals } from "@lib/data/deals-public"
import CategoryHero from "@modules/categories/components/category-hero"
import CatalogBrowser from "@modules/store/components/catalog-browser/tiered"
import ActionButton from "@modules/design/components/action-button"
import { HttpTypes } from "@medusajs/types"
import { notFound, unstable_rethrow } from "next/navigation"
import { keepBriefly } from "@lib/util/keep-briefly"
import SkeletonListing from "@modules/skeletons/templates/skeleton-listing"
import { Suspense } from "react"

/** A failed decoration read is left out; Next's own control flow still passes through (review finding 10). */
const orNull = async (error: unknown): Promise<null> => {
  unstable_rethrow(error)
  await keepBriefly("category summary", { bounded: true }) // the hero renders from a fallback: keep that render 15 s, not 5 minutes
  return null
}

async function DealsLink() {
  const deals = await listDeals()
  return deals.length > 0 ? <ActionButton href="/deals" variant="outline" className="!whitespace-normal text-center">Find Deals</ActionButton> : null
}

async function CategoryListing({ initial, tiers, category, countryCode, scope }: {
  initial: ReturnType<typeof listingForPage>
  tiers: ReturnType<typeof queryTierViewOrNone>
  category: CatalogCategory | null
  countryCode: string
  scope: CatalogScope
}) {
  const [page, tierView] = await Promise.all([initial, tiers])
  if (!page) notFound()
  // A listing the server could not read renders as the plain grid the browser fills (catalog-query.ts queryListingPage).
  return <CatalogBrowser initial={page} countryCode={countryCode} scope={scope} category={category} tierView={page.unavailable || page.stale ? null : tierView}
    tierDescriptions={Object.fromEntries((category?.tiers ?? []).map((tier) => [tier.slug, tierDescription(category!.handle, tier.slug) ?? ""]))}
    facets={["feeling", "strain", "tier", "format", "brand", "potency"]} noun="result" />
}

/** The existing tagged summary paints the opening while the listing and optional deal link stream. */
export default async function CategoryTemplate({ category, countryCode }: {
  category: HttpTypes.StoreProductCategory
  countryCode: string
}) {
  if (!category || !countryCode) notFound()
  const scope = parseScope(`category:${category.handle}`)
  if (!scope) notFound()
  const initial = listingForPage(countryCode, scope)
  const tiers = queryTierViewOrNone(countryCode, scope)
  // The hero count comes from the catalog summary. When that read fails (a loaded backend), it falls back to the same
  // number taken from this category's listing (products with a size that can be bought, the summary's own rule), so a
  // first visit is not the error page; only when neither can be read does the page fail (speed lane).
  const [categories, summary] = await Promise.all([
    listCategoriesWithCounts(countryCode).catch(orNull),
    getCatalogSummary(countryCode).catch(orNull),
  ])
  const meta = (categories ?? (await getCatalogMeta()).categories).find((c) => c.id === category.id) ?? null
  const tagline = meta?.highlight || category.description || null
  const available = summary
    ? summary.categories.find((c) => c.handle === category.handle)?.available ?? 0
    : ((await scopedCatalog(countryCode, scope)) ?? []).filter((item) => !item.soldOut).length

  return (
    <div data-testid="category-container">
      <CategoryHero title={category.name} tagline={tagline && tagline !== category.name ? tagline : null}
        itemCount={available} image={meta?.heroImage ?? null} imageSize={meta?.heroImageSize ?? null} hasDeals={false}
        dealsAction={<Suspense fallback={null}><DealsLink /></Suspense>} />
      <Suspense fallback={<SkeletonListing />}>
        <CategoryListing initial={initial} tiers={tiers} category={meta} countryCode={countryCode} scope={scope} />
      </Suspense>
    </div>
  )
}
