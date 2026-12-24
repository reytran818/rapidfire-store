"use client"

import { useBag } from "@lib/context/bag-context"
import { clx } from "@modules/common/components/ui"

/**
 * The bag item count badge. Bumps (a short scale pop) each time an add lands:
 * keying the element on `bump` restarts the CSS animation.
 */
export default function BagCount({ className }: { className?: string }) {
  const { count, bump } = useBag()
  return (
    <span
      key={bump}
      aria-hidden
      data-testid="nav-cart-count"
      data-count={count}
      className={clx(
        "flex min-h-4 min-w-4 items-center justify-center rounded-chip px-1 font-mono text-micro font-bold leading-none",
        count > 0 ? "bg-action text-action-fg" : "hidden",
        bump > 0 && "rf-bump",
        className
      )}
    >
      {count}
    </span>
  )
}
