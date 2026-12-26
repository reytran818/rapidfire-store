"use client"

import { clsx as clx } from "clsx"
import { useRef, type ReactNode } from "react"
import type { SortKey } from "@lib/util/catalog-filters"
import OverlayBar from "@modules/common/components/overlay/bar"
import ActionButton from "@modules/design/components/action-button"
import { CloseIcon } from "@modules/design/components/icons"

export default function FilterSheet({ count, noun, onClose, tab, setTab, hasFilters, clearButton, groups, sortOptions, sort, onSort }: {
  /** null when the count is not known (the last fetch failed). */
  count: number | null
  noun: string
  onClose: () => void
  tab: "filter" | "sort"
  setTab: (tab: "filter" | "sort") => void
  hasFilters: boolean
  clearButton: ReactNode
  groups: ReactNode
  sortOptions: { value: SortKey; label: string }[]
  sort: SortKey
  onSort: (sort: SortKey) => void
}) {
  const tabs = useRef<Partial<Record<"filter" | "sort", HTMLButtonElement | null>>>({})
  return <>
        <div className="flex min-h-[4.0625rem] shrink-0 items-center justify-center px-14 text-center">
          <h2 className="font-display text-[1.125rem] font-bold">
            {count === null ? "Results" : `Showing ${count} ${count === 1 ? "Result" : "Results"}`}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="absolute right-0 top-0 flex size-[65px] items-center justify-center text-fg hover:bg-panel-raised"
          >
            <CloseIcon size={28} />
          </button>
        </div>
        <div role="tablist" aria-label="Filter or sort" className="flex shrink-0">
          {(["filter", "sort"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              id={`sheet-tab-${t}`}
              ref={(node) => { tabs.current[t] = node }}
              tabIndex={tab === t ? 0 : -1}
              aria-selected={tab === t}
              aria-controls={`sheet-panel-${t}`}
              onClick={() => setTab(t)}
              onKeyDown={(event) => {
                const next = event.key === "Home" ? "filter" : event.key === "End" ? "sort"
                  : event.key === "ArrowLeft" || event.key === "ArrowRight" ? (t === "filter" ? "sort" : "filter") : null
                if (!next) return
                event.preventDefault()
                setTab(next)
                tabs.current[next]?.focus()
              }}
              className={clx(
                "min-h-11 w-1/2 border-b-2 font-display text-[0.9375rem] font-bold capitalize",
                tab === t ? "border-hairline-strong" : "border-transparent opacity-60"
              )}
            >
              {t}
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          id={`sheet-panel-${tab}`}
          aria-labelledby={`sheet-tab-${tab}`}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 pt-4"
        >
          {tab === "filter" ? (
            <>
              {hasFilters && <div className="-mt-2 mb-2">{clearButton}</div>}
              {groups}
            </>
          ) : (
            <fieldset>
              <legend className="sr-only">Sort by</legend>
              {sortOptions.map(
                (o) => (
                  <label
                    key={o.value}
                    className="flex min-h-[2.875rem] cursor-pointer items-center gap-3 border-b border-hairline-strong text-body last:border-b-0"
                  >
                    <input
                      type="radio"
                      name="sort"
                      value={o.value}
                      checked={sort === o.value}
                      onChange={() => onSort(o.value)}
                      className="size-4 accent-[oklch(var(--rf-action))]"
                    />
                    {o.label}
                  </label>
                )
              )}
            </fieldset>
          )}
        </div>
        <OverlayBar className="shrink-0 border-t border-hairline p-4">
          <ActionButton
            size="lg"
            fullWidth
            onClick={onClose}
            data-testid="sheet-done"
          >
            {count === null ? "Done" : `Show ${count} ${count === 1 ? noun : `${noun}s`}`}
          </ActionButton>
        </OverlayBar>
  </>
}
