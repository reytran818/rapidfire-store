"use client"

import { FILTER_PARAM, useUrlOverlay } from "@lib/hooks/use-url-overlay"
import {
  countFilters,
  emptyFilters,
  FacetKey,
  Filters,
  parseFilters,
  SORT_OPTIONS,
} from "@lib/util/catalog-filters"
import type { CatalogCategory } from "@lib/data/catalog"
import type {
  CatalogPage,
  CatalogScope,
  TierView,
} from "@lib/util/catalog-page"
import dynamic from "next/dynamic"
import { filterSheet } from "@lib/performance/overlay-loaders"

const FilterSheet = dynamic(filterSheet.load, { ssr: false })

import Overlay from "@modules/common/components/overlay"
import ActionButton from "@modules/design/components/action-button"
import { CloseIcon, SearchIcon } from "@modules/design/components/icons"
import ProductTile from "@modules/products/components/product-tile"
import { usePathname } from "next/navigation"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { useEffect, useMemo, useRef, useState } from "react"
import { commitFilters } from "./commit"
import FilterGroups from "./filter-groups"
import type { ComponentType } from "react"
import type { TierSectionsProps } from "./tier-sections"
import { useCatalogResults } from "./use-catalog-results"
import SortSelect from "./sort-select"

export type CatalogBrowserProps = {
  /**
   * The default view of this listing (newest first, nothing filtered): its first page, the total and the facet counts.
   * The page is rendered once for everybody; any other view is fetched from /api/catalog.
   */
  initial: CatalogPage
  countryCode: string
  /** What the listing is about: the whole menu, one category or one brand. */
  scope: CatalogScope
  /** Which facets to offer. Category pages hide "category", brand pages "brand". */
  facets: FacetKey[]
  /** Singular noun for the result count. */
  noun?: string
  /** Show a search field above the grid (the all-products page). */
  searchable?: boolean
  /** Reuse the store toolbar without adding a search field. */
  compact?: boolean
  /**
   * A category with tiers shows one carousel per tier (in the category's own order) until any filter is chosen; then
   * the filtered grid takes over. `tierView` holds the rails, computed by the server page.
   */
  category?: CatalogCategory | null
  tierView?: TierView | null
  tierDescriptions?: Record<string, string>
  /**
   * The tier rails, supplied only by the tiered category browser (`./tiered`), so the store and brand pages do not
   * ship the carousel code they never render.
   */
  tierRails?: ComponentType<TierSectionsProps>
  /** Offer the "sale items only" pill (hidden on the sale view itself). */
  showSale?: boolean
}

const noun_ = (noun: string, n: number) => (n === 1 ? noun : `${noun}s`)

/**
 * Listing browser: a filter panel above the product grid; below
 * 768 a FILTER button opens a bottom sheet with Filter and Sort tabs. Pills
 * are multi-select inside a group (OR) and AND across groups; results update
 * live and the URL is rewritten with replaceState, so a link reproduces the
 * view. No dead ends: pills with no matches are disabled and an empty result
 * offers "Clear N filters".
 */
export default function CatalogBrowser({
  initial,
  countryCode,
  scope,
  facets: shownFacets,
  noun = "result",
  searchable,
  compact = searchable,
  category,
  tierView = null,
  tierDescriptions = {},
  tierRails: TierSections,
  showSale = true,
}: CatalogBrowserProps) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const overlay = useUrlOverlay()
  const sheetOpen = searchParams.get(FILTER_PARAM) === "1"

  const filters = useMemo(
    () => parseFilters(searchParams),
    [searchParams],
  )

  const results = useCatalogResults({ countryCode, scope, filters, initial })
  const { page } = results
  const [qInput, setQInput] = useState(filters.q)
  const [tab, setTab] = useState<"filter" | "sort">("filter")
  const lastPushedQ = useRef(filters.q)
  const debounce = useRef<number | undefined>(undefined)

  // URL is the source of truth; replaceState keeps it shareable without a server round trip.
  const commit = (patch: Partial<Filters>) => commitFilters(pathname, { ...filters, ...patch })

  // Pick up q changes that originate outside this component (nav search "see all").
  useEffect(() => {
    if (filters.q !== lastPushedQ.current) {
      lastPushedQ.current = filters.q
      setQInput(filters.q)
    }
  }, [filters.q])

  useEffect(() => () => window.clearTimeout(debounce.current), [])

  const onQueryChange = (value: string) => {
    setQInput(value)
    window.clearTimeout(debounce.current)
    debounce.current = window.setTimeout(() => {
      lastPushedQ.current = value.trim()
      commit({ q: value })
    }, 200)
  }

  const toggle = (key: FacetKey, value: string) => {
    const current = filters[key]
    commit({
      [key]: current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value],
    })
  }

  const potencyAvailable = page.potencyAvailable
  const sortOptions = SORT_OPTIONS.filter(
    (o) => o.value !== "thc_desc" || potencyAvailable,
  )
  const offered = shownFacets.filter((k) => k !== "potency" || potencyAvailable)
  const facetOptions = page.facets

  // Facets not offered on this page cannot be cleared from here.
  const activeCount = countFilters(filters, offered)
  const hasFilters = activeCount > 0 || filters.q.trim() !== ""

  const clearAll = () => {
    window.clearTimeout(debounce.current)
    lastPushedQ.current = ""
    setQInput("")
    commit(emptyFilters(filters.sort))
  }

  const shown = results.items
  const total = results.loading || results.unknown ? null : page.total
  const clearLabel = filters.q.trim()
    ? activeCount ? "Clear all" : "Clear search"
    : `Clear ${activeCount} filter${activeCount === 1 ? "" : "s"}`

  const showTiers = !!category && !!tierView && !hasFilters && !filters.view

  const groups = (compact = false) => (
    <FilterGroups
      compact={compact}
      filters={filters}
      facets={facetOptions}
      show={offered}
      aiFeelings={page.aiFeelings}
      showSale={showSale && filters.view !== "new"}
      onToggle={toggle}
      onView={(on) => commit({ view: on ? "sale" : "" })}
      onStock={(on) => commit({ inStock: on })}
      onPrice={(min, max) =>
        commit({ minPrice: min, maxPrice: max })
      }
    />
  )

  const clearButton = hasFilters && (
    <button
      type="button"
      onClick={clearAll}
      className="rf-catalog-clear"
      data-testid="clear-filters"
    >
      <CloseIcon size={24} />
      {clearLabel}
    </button>
  )

  // A failed fetch leaves the previous filter's page on screen: never state its count or call it "no results".
  const resultsHeading = results.unknown ? null : (
    <h2
      className={compact
        ? hasFilters || filters.view ? "text-note text-fg-muted" : "sr-only"
        : "sr-only font-display text-[1.5rem] font-bold leading-none small:not-sr-only"}
      aria-live="polite"
      data-testid="result-count"
    >
      {total === null ? "Updating products..." : `Showing ${total} ${noun_(noun, total)}`}
    </h2>
  )

  return (
    <div className="rf-catalog-browser" data-searchable={searchable || undefined} data-compact={compact || undefined} data-testid="catalog-browser"
      // Server marker of a degraded listing (lib/data/listing-recovery.ts): the next good render purges the edge copy.
      data-listing-state={initial.unavailable ? "unavailable" : initial.stale ? "stale" : undefined}>
      {showTiers && category && tierView && TierSections ? (
        <TierSections
          tierDescriptions={tierDescriptions}
          category={category}
          view={tierView}
          onPick={commit}
        />
      ) : (
        <div className="rf-catalog-layout content-container">
          <aside aria-label="Filters" className="rf-catalog-filters">
            {searchable && (
              <form
                role="search"
                aria-label="Search products"
                className="rf-catalog-search"
                onSubmit={(event) => {
                  event.preventDefault()
                  onQueryChange(qInput)
                }}
              >
                <label>
                  <span className="sr-only">Find a product in this list</span>
                  <SearchIcon size={20} />
                  <input
                    type="search"
                    inputMode="search"
                    enterKeyHint="search"
                    autoComplete="off"
                    value={qInput}
                    onChange={(e) => onQueryChange(e.target.value)}
                    placeholder="Find a product"
                    data-testid="catalog-search"
                  />
                </label>
                <button
                  type="submit"
                  data-testid="catalog-search-submit"
                >
                  Search
                </button>
              </form>
            )}
            {!compact && groups()}
            <div className="rf-catalog-filter-row">
              {compact && groups(true)}
              {clearButton}
              <SortSelect
                value={filters.sort}
                onChange={(sort) => commit({ sort })}
                options={sortOptions}
              />
            </div>
          </aside>

          <div className="rf-catalog-results">
            <div className="rf-results-header">
              {resultsHeading}
              <button
                type="button"
                onClick={() => {
                  filterSheet.warm()
                  setTab("filter")
                  overlay.open(FILTER_PARAM, "1")
                }}
                aria-haspopup="dialog"
                data-testid="open-filters"
                className="rf-catalog-open"
              >
                {compact ? "Filter & sort" : "Filter"}{activeCount > 0 ? ` (${activeCount})` : ""}
              </button>
            </div>

            {filters.q.trim() && !searchable && (
              <p className="mb-3 text-body text-fg-muted">
                Results for &quot;{filters.q.trim()}&quot;
              </p>
            )}

            {total === 0 ? (
              <div
                className="rf-results-empty"
                data-testid="empty-state"
              >
                <p className="rf-results-title">
                  {hasFilters ? "No matches. Try a shorter search or fewer filters." : "Nothing here yet."}
                </p>
                {!hasFilters && <p className="text-body text-fg-muted">Open Shop to browse categories.</p>}
                {hasFilters && (
                  <ActionButton
                    size="lg"
                    onClick={clearAll}
                    className="mt-6 px-20"
                  >
                    {clearLabel}
                  </ActionButton>
                )}
              </div>
            ) : (
              <div aria-busy={results.loading} data-testid="results">
                {results.error && (
                  <div
                    role="alert"
                    className="rf-results-alert"
                  >
                    <p className="text-body text-danger">
                      We could not load these products.
                    </p>
                    <ActionButton
                      size="lg"
                      onClick={results.retry}
                      className="px-[68px]"
                    >
                      Try again
                    </ActionButton>
                  </div>
                )}

                <ul
                  className="rf-results-grid"
                  data-testid="products-list"
                >
                  {shown.map((item, index) => (
                    <li key={item.id} className="min-w-0">
                      <ProductTile
                        item={item}
                        priority={index === 0}
                        eager={index < 10}
                        imageSizes="(min-width: 1280px) 234px, (min-width: 992px) calc((100vw - 112px) / 5), (min-width: 768px) calc((100vw - 96px) / 4), (min-width: 576px) calc((100vw - 80px) / 3), calc((100vw - 48px) / 2)"
                      />
                    </li>
                  ))}
                </ul>

                {results.hasMore && !results.error && total !== null && (
                  <div className="rf-results-more">
                    <p className="font-mono text-body text-fg-muted">
                      {shown.length} of {total}
                    </p>
                    <ActionButton
                      size="lg"
                      onClick={results.loadMore}
                      disabled={results.loadingMore}
                      className="px-[68px]"
                      data-testid="show-more"
                    >
                      {results.loadingMore ? "Loading" : "Load more"}
                    </ActionButton>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Phone sheet: Filter and Sort tabs (spec 3.10). */}
      <Overlay
        open={sheetOpen}
        onClose={() => overlay.close(FILTER_PARAM)}
        size="sheet"
        bare
        label="Filter and sort"
        data-testid="filter-sheet"
      >
        <FilterSheet
          count={total}
          noun={noun}
          onClose={() => overlay.close(FILTER_PARAM)}
          tab={tab}
          setTab={setTab}
          hasFilters={hasFilters}
          clearButton={clearButton}
          groups={groups()}
          sortOptions={sortOptions}
          sort={filters.sort}
          onSort={(sort) => commit({ sort })}
        />
      </Overlay>
    </div>
  )
}
