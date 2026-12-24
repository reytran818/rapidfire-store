"use client"

import type { CardItem } from "@lib/data/catalog"
import { clsx as clx } from "clsx"
import ProductTile from "../product-tile"
import RailScroller from "./rail-scroller"

type ProductRailProps = {
  items: CardItem[]
  /** Accessible name of the scroller, e.g. "Flower". */
  label: string
  /** Eager-load the first tiles (top of the page). */
  priority?: boolean
  eager?: boolean
  /** "page" bleeds to the page gutter; "modal" to the modal padding. */
  edge?: "page" | "modal"
  /** Compact tiles (192px) for the bag upsell. */
  compact?: boolean
  className?: string
}

// A phone shows about two tiles of a rail (192 px of 375), so only the first two load before layout; the others use the
// browser's own lazy loading, which still fetches every tile that is on screen. More eager tiles only compete with the LCP picture.
const EAGER_TILES = 2

/** Horizontal snap scroller of product tiles. */
export default function ProductRail({
  items,
  label,
  priority,
  eager = priority,
  edge = "page",
  compact,
  className,
}: ProductRailProps) {
  return (
    <RailScroller label={label} edge={edge} count={items.length} pagination={edge === "page" && !compact} className={className}>
      {items.map((item, index) => (
        <li key={item.id} className={clx("shrink-0", compact ? "w-[192px]" : "w-tile")}>
          <ProductTile item={item} priority={priority && index === 0} eager={eager && index < EAGER_TILES} imageSizes={compact ? "192px" : "(min-width: 1280px) 230px, (min-width: 1200px) 18vw, (min-width: 992px) 23vw, (min-width: 768px) 29vw, (min-width: 576px) 38vw, 46vw"} />
        </li>
      ))}
    </RailScroller>
  )
}
