"use client"

import { clsx as clx } from "clsx"
import { ChevronLeftIcon, ChevronRightIcon } from "@modules/design/components/icons"
import { ReactNode, useCallback, useEffect, useRef, useState } from "react"

type RailScrollerProps = {
  /** Accessible name of the scroller, e.g. "Flower". */
  label: string
  /** "page" bleeds to the page gutter; "modal" to the modal padding. */
  edge?: "page" | "modal"
  /** Number of items, so arrows re-measure when it changes. */
  count: number
  /** Pill pagination dots and the "Swipe left or right" hint under the rail (the carousel footer of the older store). */
  pagination?: boolean
  className?: string
  /** The `<li>` items. */
  children: ReactNode
}

/**
 * Horizontal snap scroller (product tiles, recommendation cards). Swipe on
 * touch, arrow buttons on desktop (the scroller itself stays keyboard
 * reachable through its items).
 */
export default function RailScroller({
  label,
  edge = "page",
  count,
  pagination,
  className,
  children,
}: RailScrollerProps) {
  const scroller = useRef<HTMLUListElement>(null)
  const [canPrev, setCanPrev] = useState(false)
  const [canNext, setCanNext] = useState(false)
  const [pages, setPages] = useState(0)
  const [page, setPage] = useState(0)

  const update = useCallback(() => {
    const el = scroller.current
    if (!el) return
    setCanPrev(el.scrollLeft > 4)
    setCanNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
    const total = Math.max(1, Math.ceil((el.scrollWidth - 4) / Math.max(1, el.clientWidth)))
    const span = el.scrollWidth - el.clientWidth
    setPages(total)
    setPage(span <= 0 ? 0 : Math.min(total - 1, Math.round((el.scrollLeft / span) * (total - 1))))
  }, [])

  useEffect(() => {
    update()
    const el = scroller.current
    if (!el) return
    el.addEventListener("scroll", update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      el.removeEventListener("scroll", update)
      observer.disconnect()
    }
  }, [update, count])

  // Spec 3.9: one click moves about 1190px at a 1440px viewport, i.e. the
  // visible width minus the arrow gutter (about 5.5 tiles).
  const scrollBy = (direction: 1 | -1) => {
    const el = scroller.current
    if (!el) return
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    const tile = el.querySelector("li")?.getBoundingClientRect().width ?? 200
    const distance = Math.max(tile + 16, el.clientWidth - 250)
    el.scrollBy({
      left: direction * distance,
      behavior: reduce ? "auto" : "smooth",
    })
  }

  const arrow = (direction: 1 | -1, enabled: boolean) => (
    <button
      type="button"
      onClick={() => scrollBy(direction)}
      aria-label={direction === 1 ? `Scroll ${label} forward` : `Scroll ${label} back`}
      tabIndex={enabled ? 0 : -1}
      aria-hidden={!enabled}
      className={clx(
        "peer group/arrow absolute top-1/2 z-arrow hidden h-rail-arrow w-rail-arrow -translate-y-1/2 items-center justify-center small:flex",
        "opacity-0 transition-[opacity,transform] duration-base ease-standard focus-visible:opacity-100 group-hover/rail:opacity-100",
        direction === 1
          ? "right-0 translate-x-1 group-hover/rail:translate-x-0"
          : "left-0 -translate-x-1 group-hover/rail:translate-x-0",
        !enabled && "!pointer-events-none !opacity-0"
      )}
      data-testid={direction === 1 ? "rail-next" : "rail-prev"}
    >
      <span className="flex size-10 items-center justify-center rounded-full bg-fg text-canvas shadow-arrow">
        {direction === 1 ? <ChevronRightIcon /> : <ChevronLeftIcon />}
      </span>
    </button>
  )

  const fade = (side: "left" | "right", show: boolean) => (
    <div
      aria-hidden
      className={clx(
        "rf-rail-fade pointer-events-none absolute inset-y-0 z-fade hidden w-rail-fade transition-opacity duration-base small:block",
        side === "left" ? "left-0 bg-gradient-to-r" : "right-0 bg-gradient-to-l",
        show ? "opacity-100" : "opacity-0"
      )}
    />
  )

  return (
    <div className={clx("rf-catalog-rail", pagination && "rf-catalog-rail-page", className)}>
    <div className="group/rail relative">
      {fade("left", canPrev)}
      {fade("right", canNext)}
      {arrow(-1, canPrev)}
      {arrow(1, canNext)}
      <ul
        ref={scroller}
        role="list"
        aria-label={label}
        className={clx(
          "snap-rail flex gap-rail-gap overflow-x-auto pb-1 no-scrollbar",
          edge === "page"
            ? "-mx-gutter px-gutter scroll-px-gutter"
            : "-mx-modal-pad px-modal-pad scroll-px-modal-pad"
        )}
      >
        {children}
      </ul>
    </div>
      {pagination && (
        // The row keeps its height before the dots are measured, so nothing shifts when the page hydrates.
        <div className="mt-3 flex min-h-6 items-center justify-between gap-4" data-testid="rail-footer">
          <div aria-hidden className="flex items-center gap-1.5" data-testid="rail-dots">
            {pages > 1 &&
              Array.from({ length: pages }, (_, index) => (
                <span
                  key={index}
                  className={clx(
                    "block size-2",
                    index === page ? "!w-6 rounded-chip bg-fg" : "rounded-full bg-hairline-strong"
                  )}
                />
              ))}
          </div>
          {pages > 1 && (
            <p className="hidden font-display text-micro font-medium uppercase tracking-[0.3em] text-fg-muted small:block">
              Swipe left or right
            </p>
          )}
        </div>
      )}
    </div>
  )
}
