import type { CatalogItem } from "@lib/data/catalog"
import { FEELINGS_AI_NOTE, feelingLabel, feelingRail, hasAiFeelings } from "@lib/util/feelings"
import LocalizedClientLink from "@modules/common/components/localized-client-link"

export default function ShopByFeeling({ items = [], summary }: {
  items?: CatalogItem[]
  summary?: { value: string; count: number; ai: boolean }[]
}) {
  const feelings = summary
    ? summary.map((f) => ({ ...f, label: feelingLabel(f.value) }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, 6)
    : feelingRail(items)
  const ai = summary
    ? summary.some((f) => f.ai && feelings.some((shown) => shown.value === f.value))
    : hasAiFeelings(items, feelings.map((f) => f.value))
  if (!feelings.length) return null

  return (
    <section data-clarity-mask="True" aria-labelledby="shop-by-feeling" className="rf-home-feelings content-container mb-[var(--rf-section-mb)] mt-[var(--rf-section-mt)]" data-testid="shop-by-feeling">
      <h2 id="shop-by-feeling" className="font-display text-display font-semibold">Shop by feeling</h2>
      {ai && <p className="mt-1 text-section-sub text-fg-muted">{FEELINGS_AI_NOTE}</p>}
      <ul className="mt-8 flex flex-wrap gap-3" aria-label="Feelings">
        {feelings.map((feeling) => (
          <li key={feeling.value} className="shrink-0 snap-start">
            <LocalizedClientLink fullNavigation href={`/store?feeling=${encodeURIComponent(feeling.value)}`} className="flex min-h-11 min-w-36 flex-col rounded-chip bg-panel px-4 py-3 text-fg hover:bg-panel-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
              <span className="font-display text-body font-medium">{feeling.label}</span>
              <span className="mt-1 font-mono text-body text-fg-muted">{feeling.count} product{feeling.count === 1 ? "" : "s"}</span>
            </LocalizedClientLink>
          </li>
        ))}
      </ul>
    </section>
  )
}
