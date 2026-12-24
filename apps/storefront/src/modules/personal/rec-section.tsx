import type { BuyAgainCard, RecommendationCard } from "@lib/data/recommendations"
import RecRail from "./deferred-rec-rail"
import { ReactNode } from "react"

type RecSectionProps = {
  id: string
  title: string
  subtitle?: string
  cards: (RecommendationCard | BuyAgainCard)[]
  /** Right-hand slot in the heading row (a "Reorder" button, a "Clear" link). */
  action?: ReactNode
  priority?: boolean
  testId?: string
}

/**
 * A personalised carousel with the same heading rhythm as the menu sections
 * (bold title, muted line, rail). Renders nothing for an empty list, so a rail
 * never shows an empty box.
 */
export default function RecSection({
  id,
  title,
  subtitle,
  cards,
  action,
  priority,
  testId,
}: RecSectionProps) {
  if (cards.length === 0) return null
  const headingId = `rec-${id}`
  return (
    <section
      aria-labelledby={headingId}
      className="content-container mb-[var(--rf-section-mb)] mt-[var(--rf-section-mt)]"
      data-testid={testId ?? `rec-section-${id}`}
    >
      <div className="mb-4 flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 id={headingId} className="font-display text-display font-semibold">
            {title}
          </h2>
          {subtitle && (
            <p className="mt-1 max-w-[992px] text-section-sub text-fg-muted">{subtitle}</p>
          )}
        </div>
        {action}
      </div>
      <RecRail cards={cards} label={title} priority={priority} />
    </section>
  )
}
