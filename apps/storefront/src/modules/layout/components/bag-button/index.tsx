"use client"

import { useBag } from "@lib/context/bag-context"
import { clsx as clx } from "clsx"
import { BagIcon } from "@modules/design/components/icons"

/**
 * Header bag button; opens the bag modal (?bag=1). With items in the bag the
 * whole button fills with the action colour and the count sits inside the
 * glyph (spec 3.1), and the bag is announced by its label. The count is the
 * live one (`liveCount`): it moves the moment an add is made and rolls back on a
 * refusal, and shows nothing until the shell has answered, so a restored local
 * copy is never counted (owner direction 2026-12-04).
 */
export default function BagButton() {
  const { liveCount, openBag, isOpen, bump } = useBag()
  const count = liveCount ?? 0
  const active = count > 0

  return (
    <button
      type="button"
      onClick={openBag}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-label={`Open cart, ${count} ${count === 1 ? "item" : "items"}`}
      data-testid="nav-cart-link"
      data-bag-target
      className={clx(
        "relative flex min-h-11 min-w-11 items-center justify-center rounded-full",
        active
          ? "bg-action text-action-fg hover:bg-action-hover"
          : "rf-header-btn"
      )}
    >
      <BagIcon size={26} />
      <span
        aria-hidden
        className="absolute left-1/2 top-1/2 mt-[3px] -translate-x-1/2 -translate-y-1/2"
      >
        <span key={bump} className={clx("block", bump > 0 && "rf-bump")}>
          <span
            data-testid="nav-cart-count"
            data-count={count}
            className={clx(
              "block font-mono text-micro font-bold leading-none",
              active ? "" : "hidden"
            )}
          >
            {count}
          </span>
        </span>
      </span>
    </button>
  )
}
