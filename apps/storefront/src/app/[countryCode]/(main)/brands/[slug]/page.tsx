import { Metadata } from "next"
import { notFound } from "next/navigation"

import { getCatalogMeta } from "@lib/data/catalog"
import { listingForPage, listingRobots, scopedCatalog } from "@lib/data/catalog-query"
import { unstable_rethrow } from "next/navigation"
import { keepBriefly } from "@lib/util/keep-briefly"
import { parseScope, type CatalogScope } from "@lib/util/catalog-page"
import { pageMetadata } from "@lib/seo/metadata"
import { prettifySlug } from "@lib/util/strain"
import CatalogBrowser from "@modules/store/components/catalog-browser"
import SkeletonListing from "@modules/skeletons/templates/skeleton-listing"
import { Suspense } from "react"
import BrandAvatar from "@modules/brands/components/brand-avatar"
import BrandBanner from "@modules/brands/components/brand-banner"

type Props = { params: Promise<{ countryCode: string; slug: string }> }

const brandName = async (slug: string) => {
  const meta = await getCatalogMeta()
  return meta.brandNames[slug] ?? prettifySlug(slug)
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug, countryCode } = await props.params
  const name = await brandName(slug)
  const scope = parseScope(`brand:${slug}`)
  return pageMetadata({
    title: name,
    description: `Shop ${name} products at Rapid Fire.`,
    path: `/${countryCode}/brands/${slug}`,
    ...(scope ? await listingRobots(countryCode, scope) : {}),
  })
}

/**
 * Brand page (spec 3.11): a cover band (the brand's approved banner art when it has some), a round avatar overlapping it (the
 * brand's logo over its initial, `BrandAvatar`), the name, a line built only from real
 * data, then the filter sidebar and product grid.
 */
export default async function BrandPage(props: Props) {
  const { countryCode, slug } = await props.params
  const scope = parseScope(`brand:${slug}`)
  if (!scope) notFound()
  const initial = listingForPage(countryCode, scope)
  // The categories line is decoration: a failed read leaves it out rather than failing the page.
  const items = scopedCatalog(countryCode, scope).catch(async (error) => {
    unstable_rethrow(error)
    await keepBriefly("brand categories", { bounded: true }) // keep the fallback render 15 s, not 5 minutes (review fix2 finding 1)
    return null
  })
  const name = await brandName(slug)

  return (
    <div data-testid="brand-page">
      <BrandBanner slug={slug} />
      <section
        aria-labelledby="brand-name"
        // Overlap at most half the banner: a percentage margin follows the page width (and so the banner height), never
        // the text size, so the mark cannot rise above the banner at enlarged text.
        className="content-container relative mb-4 mt-[max(-5rem,calc(min(100%,var(--rf-content-max))*-0.1875))] small:mt-[max(-5rem,calc(min(100%,var(--rf-content-max))*-0.1111))]"
      >
        <BrandAvatar slug={slug} name={name} />
        <h1
          id="brand-name"
          className="mb-2 mt-3 break-words font-display text-display font-semibold tracking-tight"
        >
          {name}
        </h1>
        <p className="max-w-prose break-words text-prose text-fg-muted">
          <Suspense fallback={null}>
            <BrandCount initial={initial} items={items} />
          </Suspense>
        </p>
      </section>
      <Suspense fallback={<SkeletonListing />}>
        <BrandListing initial={initial} countryCode={countryCode} scope={scope} />
      </Suspense>
    </div>
  )
}


// The completed listing is already the authoritative count. A second full-catalog summary must not gate it.
async function BrandCount({ initial, items }: {
  initial: ReturnType<typeof listingForPage>
  items: Promise<Awaited<ReturnType<typeof scopedCatalog>>>
}) {
  const page = await initial
  if (!page || (page.total === 0 && !page.unavailable)) notFound()
  // No count while the listing is unavailable: the browser loads the products, the page states nothing it cannot back.
  if (page.unavailable || page.stale) return null
  return <>
    {page.total} product{page.total === 1 ? "" : "s"} on the menu
    <Suspense fallback="."><BrandCategories items={items} /></Suspense>
  </>
}

async function BrandCategories({ items }: { items: Promise<Awaited<ReturnType<typeof scopedCatalog>>> }) {
  const products = await items
  const categories = Array.from(new Map((products ?? []).map((item) => [item.category?.handle, item.category?.name])).values()).filter(Boolean)
  return categories.length > 0 ? ` across ${categories.join(", ")}.` : "."
}

async function BrandListing({ initial, countryCode, scope }: {
  initial: ReturnType<typeof listingForPage>
  countryCode: string
  scope: CatalogScope
}) {
  const page = await initial
  if (!page || (page.total === 0 && !page.unavailable)) notFound()
  return <CatalogBrowser initial={page} countryCode={countryCode} scope={scope} compact
    facets={["feeling", "strain", "category", "tier", "format", "potency"]} noun="result" />
}

// Edge-cached catalog page (docs/edge-caching.md): rendered on the first request, then served as one static copy to
// everybody until it is revalidated on demand or the 5 minutes pass. It must not read cookies, headers or searchParams.
export const revalidate = 300
export const dynamicParams = true
export const generateStaticParams = async () => []
