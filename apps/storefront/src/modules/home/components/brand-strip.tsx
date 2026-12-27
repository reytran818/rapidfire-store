import { getCatalogMeta } from "@lib/data/catalog"
import { prettifySlug } from "@lib/util/strain"
import type { CatalogItem } from "@lib/data/catalog"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import BrandMark from "@modules/common/components/brand-mark"

const STRIP_SIZE = 12

/**
 * Brand grid before the home collections, with static logos or the existing wordmark fallback.
 * Brands with the most products come first.
 */
export default async function BrandStrip({ items = [], summary }: {
  items?: CatalogItem[]
  summary?: { slug: string; available: number }[]
}) {
  const counts = new Map<string, { name: string; count: number }>()
  for (const item of items) {
    if (item.soldOut) continue
    for (const b of item.brands) {
      const current = counts.get(b.slug)
      counts.set(b.slug, { name: b.name, count: (current?.count ?? 0) + 1 })
    }
  }
  if (summary) {
    const meta = await getCatalogMeta()
    for (const b of summary) {
      if (b.available > 0) counts.set(b.slug, { name: meta.brandNames[b.slug] ?? prettifySlug(b.slug), count: b.available })
    }
  }
  const brands = Array.from(counts.entries())
    .map(([slug, v]) => ({ slug, ...v }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, STRIP_SIZE)
  if (brands.length === 0) return null

  return (
    <section
      aria-labelledby="home-brands"
      className="rf-home-brands content-container mb-[var(--rf-section-mb)] mt-[var(--rf-section-mt)]"
      data-testid="brand-strip"
    >
      <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
        <h2 id="home-brands" className="font-display text-display font-semibold">
          Find your brand
        </h2>
        <LocalizedClientLink
          href="/brands"
          className="flex min-h-11 shrink-0 items-center gap-3 font-display text-body font-medium uppercase tracking-[0.2em] text-fg hover:underline"
        >
          <span>See all</span>
          <span aria-hidden className="hidden h-px w-12 bg-hairline-strong small:block" />
        </LocalizedClientLink>
      </div>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" aria-label="Brands">
        {brands.map((b) => (
          <li key={b.slug} className="min-w-0">
            <LocalizedClientLink
              href={`/brands/${b.slug}`}
              className="rf-brand-card flex min-h-32 flex-col items-center justify-center gap-3 rounded-tile p-4 text-center"
            >
              <BrandMark slug={b.slug} showWordmark wordmark={
                <span className="max-w-full break-words font-display text-[1.125rem] font-semibold leading-tight">{b.name}</span>
              } />
              {" "}
              <span className="font-display text-micro font-medium uppercase tracking-[0.2em] opacity-80">
                {b.count} {b.count === 1 ? "product" : "products"}
              </span>
            </LocalizedClientLink>
          </li>
        ))}
      </ul>
    </section>
  )
}
