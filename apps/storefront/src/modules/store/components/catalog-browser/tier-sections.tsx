"use client"

import type { CatalogCategory } from "@lib/data/catalog"
import type { TierView } from "@lib/util/catalog-page"
import { FEELINGS_AI_NOTE } from "@lib/util/feelings"
import type { Filters } from "@lib/util/catalog-filters"
import { clsx as clx } from "clsx"
import MenuSection from "@modules/products/components/menu-section"
import { useState } from "react"

const BRAND_CHIPS = 2

const Chip = ({
  active,
  onClick,
  children,
  testId,
}: {
  active?: boolean
  onClick: () => void
  children: React.ReactNode
  testId?: string
}) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={active}
    data-testid={testId}
    className={clx(
      "min-h-11 min-w-11 shrink-0 rounded-chip px-3 font-display text-tile-meta font-semibold uppercase tracking-[0.1em]",
      active ? "bg-fg text-canvas" : "bg-panel text-fg hover:bg-panel-raised"
    )}
  >
    {children}
  </button>
)

/** The unfiltered state ("All") is where this view is, so it is text, not a button that does nothing. */
const CurrentChip = ({ children, testId }: { children: React.ReactNode; testId?: string }) => (
  <span
    aria-current="true"
    data-testid={testId}
    className="flex min-h-11 min-w-11 shrink-0 items-center rounded-chip bg-fg px-3 font-display text-tile-meta font-semibold uppercase tracking-[0.1em] text-canvas"
  >
    {children}
  </span>
)

/**
 * Tier sections for a category (original rule 7): one carousel per tier in the
 * category's own tier order, each with its count (links to the filtered grid,
 * `?tier=slug`) and a one-line description. Product type and brand chips sit on
 * top and work here too (the original's chips did nothing on tiered pages).
 */
export type TierSectionsProps = {
  category: CatalogCategory
  view: TierView
  /** A chip narrows the listing: it becomes the filter in the URL, and the grid takes over from the rails. */
  onPick: (patch: Partial<Filters>) => void
  tierDescriptions: Record<string, string>
}

export default function TierSections({
  category,
  view,
  onPick,
  tierDescriptions,
}: TierSectionsProps) {
  const [allBrands, setAllBrands] = useState(false)

  const { brands, subcategories, feelings, orphans } = view
  const railOf = new Map(view.tiers.map((t) => [t.slug, t]))
  const shownBrands = allBrands ? brands : brands.slice(0, BRAND_CHIPS)

  return (
    <div className="rf-category-tiers" data-testid="tier-sections">
      <div className="content-container mt-8 flex flex-col gap-3">
        {feelings.length > 0 && (
          <fieldset data-clarity-mask="True" className="min-w-0">
            <legend className="mb-2 font-display text-body font-semibold uppercase">Feeling</legend>
            {view.aiFeelings && <p className="mb-2 text-body text-fg-muted">{FEELINGS_AI_NOTE}</p>}
            <div className="flex flex-wrap gap-2">
              {feelings.map((feeling) => (
                <Chip key={feeling.value} onClick={() => onPick({ feeling: [feeling.value] })} testId={`chip-feeling-${feeling.value}`}>
                  {feeling.label}
                </Chip>
              ))}
            </div>
          </fieldset>
        )}
        {subcategories.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 font-display text-body font-semibold uppercase">
              Product type
            </span>
            <CurrentChip testId="chip-sub-all">All</CurrentChip>
            {subcategories.map((s) => (
              <Chip
                key={s.slug}
                onClick={() => onPick({ format: [s.slug] })}
                testId={`chip-sub-${s.slug}`}
              >
                {s.name}
              </Chip>
            ))}
          </div>
        )}
        {brands.length > 1 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 font-display text-body font-semibold uppercase">
              Brands
            </span>
            <CurrentChip testId="chip-brand-all">All</CurrentChip>
            {shownBrands.map((b) => (
              <Chip
                key={b.slug}
                onClick={() => onPick({ brand: [b.slug] })}
                testId={`chip-brand-${b.slug}`}
              >
                {b.name}
              </Chip>
            ))}
            {brands.length > BRAND_CHIPS && (
              <button
                type="button"
                onClick={() => setAllBrands((v) => !v)}
                aria-expanded={allBrands}
                className="min-h-11 rounded-chip bg-panel px-3 font-display text-tile-meta font-semibold uppercase tracking-[0.1em] text-fg hover:bg-panel-raised"
              >
                {allBrands ? "Show fewer" : `+${brands.length - BRAND_CHIPS} more`}
              </button>
            )}
          </div>
        )}
      </div>

      {category.tiers.map((tier) => {
        const rail = railOf.get(tier.slug)
        return (
          <MenuSection
            key={tier.slug}
            variant="tier"
            priority={tier.slug === view.visibleTiers[0]}
            eager={view.visibleTiers.slice(0, 2).includes(tier.slug)}
            title={tier.name}
            subtitle={tierDescriptions[tier.slug] ?? ""}
            href={`/categories/${category.handle}?tier=${tier.slug}`}
            count={rail?.count ?? 0}
            items={rail?.items ?? []}
          />
        )
      })}
      {orphans.count > 0 && (
        <MenuSection
          priority={view.visibleTiers.length === 0}
          eager={view.visibleTiers.length < 2}
          title={`More ${category.name}`}
          subtitle=""
          href={`/store?category=${category.handle}`}
          count={orphans.count}
          items={orphans.items}
        />
      )}
    </div>
  )
}
