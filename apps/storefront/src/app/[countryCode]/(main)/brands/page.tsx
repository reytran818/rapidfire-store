import { Metadata } from "next"

import { listBrands } from "@lib/data/brands"
import { pageMetadata } from "@lib/seo/metadata"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import BrandMark from "@modules/common/components/brand-mark"

export async function generateMetadata(props: {
  params: Promise<{ countryCode: string }>
}): Promise<Metadata> {
  const { countryCode } = await props.params
  return pageMetadata({
    title: "Brands",
    description: "Every brand on the Rapid Fire menu.",
    path: `/${countryCode}/brands`,
  })
}

const letterOf = (name: string) => {
  const c = name.trim().charAt(0).toUpperCase()
  return /[A-Z]/.test(c) ? c : "#"
}

/**
 * Brand wall with static logos and visible names.
 */
export default async function BrandsPage(props: {
  params: Promise<{ countryCode: string }>
}) {
  const { countryCode } = await props.params
  const brands = (await listBrands(countryCode)).filter((b) => b.count > 0)

  const groups = new Map<string, typeof brands>()
  brands.forEach((b) => {
    const key = letterOf(b.name)
    groups.set(key, [...(groups.get(key) ?? []), b])
  })
  const letters = Array.from(groups.keys()).sort((a, b) =>
    a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b),
  )
  // The first phone row (two columns): a production trace names its logo as the LCP image, so it does not wait for layout.
  const eagerSlugs = new Set(letters.flatMap((letter) => groups.get(letter)!).slice(0, 2).map((b) => b.slug))

  return (
    <div data-testid="brands-page">
      <section
        className="border-b-2 border-brand bg-band text-white"
        data-hero
        data-rf-accent="section"
      >
        <div className="rf-brand-hero content-container py-6 desktop:py-8">
          <div className="grid min-w-0 gap-3">
            <h1 className="font-display text-display font-semibold tracking-tight">
              Brand Wall
            </h1>
            <p className="max-w-prose text-prose">
              Pick a brand, then browse its products.
            </p>
            <p className="font-display text-micro uppercase tracking-widest">
              <span className="font-bold tabular-nums">{brands.length}</span>{" "}
              active {brands.length === 1 ? "brand" : "brands"}
            </p>
            {/* The primary ActionButton look, written out: importing ActionButton here regroups shared client chunks on every route. */}
            <LocalizedClientLink
              href="/store"
              className="mt-4 inline-flex min-h-btn-md select-none items-center justify-center gap-2 justify-self-start rounded-btn border border-hairline-strong bg-action px-5 text-center font-display text-body font-semibold text-action-fg duration-fast ease-standard hover:bg-action-hover active:bg-action-pressed"
            >
              Browse all products
            </LocalizedClientLink>
          </div>
          <div className="rf-brand-preview" aria-hidden>
            {brands.slice(0, 6).map((brand) => (
              <span key={brand.slug} className="flex min-h-[4.5rem] min-w-0 items-center justify-center border border-hairline-strong p-3 text-center">
                {/* Decorative: the logo alone, or the name where no logo exists. Names stay on the clickable tiles below. */}
                <BrandMark slug={brand.slug} className="h-10 w-auto max-w-28" wordmark={
                  <span className="max-w-full break-words">{brand.name}</span>
                } />
              </span>
            ))}
          </div>
        </div>
      </section>
      <div className="content-container py-8 desktop:py-12">
        <h2 className="font-display text-section-title font-semibold">
          All Brands
        </h2>
        {brands.length === 0 && (
          <p className="mt-4 text-prose text-fg-muted">No brands are listed on the menu.</p>
        )}
        {letters.length > 0 && (
          <nav aria-label="Jump to letter" className="mb-6 mt-4">
            <ul className="flex flex-wrap gap-1">
              {letters.map((letter) => (
                <li key={letter}>
                  <a
                    href={`#brands-${letter === "#" ? "other" : letter}`}
                    className="flex min-h-11 min-w-11 items-center justify-center rounded-btn border border-hairline-strong font-mono text-body font-bold hover:border-hairline-strong hover:bg-panel-raised"
                  >
                    {letter}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        )}

        <ul className="rf-brand-grid grid grid-cols-2 gap-3 small:grid-cols-4">
          {letters.flatMap((letter) =>
            groups.get(letter)!.map((brand, index) => (
              <li
                key={brand.slug}
                id={
                  index === 0
                    ? `brands-${letter === "#" ? "other" : letter}`
                    : undefined
                }
                className="scroll-mt-[calc(var(--rf-header-measured,var(--rf-header-h))_+_var(--rf-gutter))]"
              >
                <LocalizedClientLink
                  href={`/brands/${brand.slug}`}
                  className="rf-brand-tile rf-brand-card flex min-h-36 flex-col items-center justify-center gap-3 rounded-tile p-5 text-center"
                  data-testid="brand-tile"
                >
                  <BrandMark slug={brand.slug} showWordmark eager={eagerSlugs.has(brand.slug)} wordmark={
                    <span className="max-w-full break-words font-display text-body font-bold leading-tight">
                      {brand.name}
                    </span>
                  } />
                  {" "}
                  <span className="font-display text-micro">
                    {brand.count} product{brand.count === 1 ? "" : "s"}
                  </span>
                </LocalizedClientLink>
              </li>
            )),
          )}
        </ul>
      </div>
    </div>
  )
}

// Edge-cached catalog page (docs/edge-caching.md): rendered on the first request, then served as one static copy to
// everybody until it is revalidated on demand or the 5 minutes pass. It must not read cookies, headers or searchParams.
export const revalidate = 300
export const dynamicParams = true
export const generateStaticParams = async () => []
