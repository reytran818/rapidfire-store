"use client"

import type { BuyAgainCard, RecommendationCard } from "@lib/data/recommendations"
import { clsx as clx } from "clsx"
import RailScroller from "../product-rail/rail-scroller"
import RecCard from "../rec-card"

type RecRailProps = {
  cards: (RecommendationCard | BuyAgainCard)[]
  label: string
  edge?: "page" | "modal"
  compact?: boolean
  priority?: boolean
  className?: string
}

/** Horizontal rail of recommendation cards. */
export default function RecRail({ cards, label, edge = "page", compact, priority, className }: RecRailProps) {
  return (
    <RailScroller label={label} edge={edge} count={cards.length} pagination={edge === "page" && !compact} className={className}>
      {cards.map((card, index) => (
        <li key={card.id} className={clx("shrink-0", compact ? "w-[192px]" : "w-tile")}>
          <RecCard card={card} priority={priority && index < 3} />
        </li>
      ))}
    </RailScroller>
  )
}
