"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { useBag } from "@lib/context/bag-context"
import {
  smartSearch,
  smartSuggest,
  SmartSearchError,
  type SmartSearchResponse,
  type SmartSuggestResponse,
} from "@lib/data/smart-search"
import { track } from "@lib/tracking/track"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import FirstField from "@modules/common/components/overlay/first-field"
import { clsx as clx } from "clsx"
import { CloseIcon, SearchIcon } from "@modules/design/components/icons"
import ProductTile from "@modules/products/components/product-tile"
import {
  isModifiedClick,
  useOpenProduct,
} from "@modules/products/hooks/use-open-product"
import ProductPhoto from "@modules/products/components/product-photo"
import { useParams, useRouter } from "next/navigation"
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react"
import {
  clearRecentSearches,
  getRecentSearches,
  getServerRecentSearches,
  rememberSearch,
  subscribeRecentSearches,
} from "@lib/search/recent-searches"
import { filterChips } from "./filter-chips"
import SearchHitCard from "./hit-card"

type QuickLink = { label: string; href: string }

const MIN_QUERY = 2
const SUGGEST_DELAY_MS = 40
const SEARCH_DELAY_MS = 220
const RESULT_LIMIT = 48

const filterNames = new Map([
  ["in_stock", "In stock"],
  ["product_types", "Product type"],
  ["strain_types", "Strain type"],
  ["price", "Price"],
  ["text", "Search terms"],
  ["feelings", "Feeling"],
  ["sizes", "Size"],
  ["tiers", "Tier"],
  ["brands", "Brand"],
  ["subcategories", "Subcategory"],
  ["categories", "Category"],
])

type Status = "idle" | "loading" | "done" | "error" | "limited"

/** One keyboard-reachable row of the type-ahead list. */
type Row =
  | { kind: "product"; id: string; label: string; handle: string; thumbnail: string | null; brand: string | null }
  | { kind: "brand"; id: string; label: string; href: string }
  | { kind: "category"; id: string; label: string; href: string }

const rowsOf = (s: SmartSuggestResponse | null): Row[] =>
  s
    ? [
        ...s.categories.map((c): Row => ({
          kind: "category",
          id: `c-${c.handle}`,
          label: c.name,
          href: `/categories/${c.handle}`,
        })),
        ...s.brands.map((b): Row => ({
          kind: "brand",
          id: `b-${b.slug}`,
          label: b.name,
          href: `/brands/${b.slug}`,
        })),
        ...s.products.map((p): Row => ({
          kind: "product",
          id: `p-${p.id}`,
          label: p.title,
          handle: p.handle,
          thumbnail: p.thumbnail,
          brand: p.brand,
        })),
      ]
    : []

const SearchPanel = ({
  onClose,
  quickLinks,
  onResults,
}: {
  onClose: () => void
  quickLinks: QuickLink[]
  onResults: (has: boolean) => void
}) => {
  const { upsellFeatured } = useBag()
  const openProduct = useOpenProduct()
  const router = useRouter()
  const { countryCode } = useParams() as { countryCode: string }
  const listId = useId()
  const [query, setQuery] = useState("")
  const [suggest, setSuggest] = useState<{ q: string; data: SmartSuggestResponse } | null>(null)
  const [result, setResult] = useState<{ q: string; data: SmartSearchResponse } | null>(null)
  const [status, setStatus] = useState<Status>("idle")
  const [retryAfter, setRetryAfter] = useState<number | null>(null)
  const [active, setActive] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const suggestAbort = useRef<AbortController | null>(null)
  const searchAbort = useRef<AbortController | null>(null)

  const q = query.trim()
  // Owner question 59 (decided A): up to five searches kept in this tab's memory only, never stored or sent.
  const recents = useSyncExternalStore(subscribeRecentSearches, getRecentSearches, getServerRecentSearches)
  const searching = q.length >= MIN_QUERY
  const suggestions = useRequestGeneration([q])
  const searches = useRequestGeneration([q, searching])

  // Type-ahead: asked on (almost) every keystroke, the previous request is
  // cancelled as soon as the next one starts.
  useEffect(() => {
    const current = suggestions.begin()
    suggestAbort.current?.abort()
    if (q.length === 0) {
      setSuggest(null)
      return
    }
    const controller = new AbortController()
    suggestAbort.current = controller
    const timer = window.setTimeout(() => {
      smartSuggest(q, { signal: controller.signal })
        .then((data) => {
          if (!current()) return
          setSuggest({ q, data })
          setActive(-1)
        })
        .catch(() => {
          // aborted, rate limited or offline: the full search below still runs
        })
    }, SUGGEST_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [q, suggestions])

  // Full search, mode=auto: names answer instantly, intent ("indica under
  // $40") is read into filters. Cancelled while the shopper keeps typing.
  useEffect(() => {
    const current = searches.begin()
    searchAbort.current?.abort()
    if (!searching) {
      setResult(null)
      setStatus("idle")
      return
    }
    const controller = new AbortController()
    searchAbort.current = controller
    setStatus("loading")
    const timer = window.setTimeout(() => {
      smartSearch(q, { mode: "auto", limit: RESULT_LIMIT, signal: controller.signal })
        .then((data) => {
          if (!current()) return
          setResult({ q, data })
          // Only the number of results is reported, never the words typed.
          track({ type: "search", results: data.total })
          setStatus("done")
          setRetryAfter(null)
        })
        .catch((error: unknown) => {
          if (!current() || controller.signal.aborted) return
          if (error instanceof SmartSearchError && error.status === 429) {
            setRetryAfter(error.retryAfter ?? null)
            setStatus("limited")
          } else {
            setStatus("error")
          }
        })
    }, SEARCH_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [q, searching, searches])

  const fresh = searching && result?.q === q ? result.data : null
  // While the next answer is on its way keep showing the previous one at full contrast
  // rather than flashing skeletons on every keystroke.
  const current = fresh ?? (searching && status === "loading" && result ? result.data : null)
  const stale = !!current && !fresh
  const chips = useMemo(() => (fresh ? filterChips(fresh.filters) : []), [fresh])
  const rows = useMemo(
    () => rowsOf(suggest?.q === q ? suggest.data : null),
    [suggest, q]
  )
  // The type-ahead list is for the moment before the results arrive.
  const showRows = rows.length > 0 && !current

  useEffect(() => {
    onResults(!!current && current.hits.length > 0)
  }, [current, onResults])

  const followRow = (row: Row) => {
    rememberSearch(q)
    if (row.kind === "product") {
      openProduct(row.handle)
    } else {
      router.push(`/${countryCode}${row.href}`)
      onClose()
    }
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !(showRows && active >= 0)) rememberSearch(q)
    if (!showRows) return
    if (event.key === "ArrowDown") {
      event.preventDefault()
      setActive((i) => (i + 1) % rows.length)
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      setActive((i) => (i <= 0 ? rows.length - 1 : i - 1))
    } else if (event.key === "Enter" && active >= 0) {
      event.preventDefault()
      followRow(rows[active])
    }
  }

  const featured = upsellFeatured.slice(0, 4)
  const paused = retryAfter
    ? `Search paused. Try again in ${retryAfter} second${retryAfter === 1 ? "" : "s"}.`
    : "Search paused. Wait a moment, then search again."
  const failed = "Search didn’t load. Check your connection and search again."
  const statusText = fresh
    ? fresh.total === 0
      ? `No results for ${q}`
      : `${fresh.total} results for ${q}${fresh.explanation ? `. ${fresh.explanation}` : ""}`
    : status === "loading"
    ? "Searching"
    : status === "limited"
    ? paused
    : status === "error"
    ? failed
    : ""

  return (
    <div className="rf-search-panel flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-header shrink-0 items-center gap-2 border-b border-hairline pl-4 sm:pl-6">
        <SearchIcon size={24} className="hidden shrink-0 small:block" />
        <FirstField
          ref={inputRef}
          type="search"
          role="combobox"
          aria-expanded={showRows}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showRows && active >= 0 ? `${listId}-${rows[active].id}` : undefined}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Name or brand"
          aria-label="Name or brand. Search products, brands and categories"
          autoComplete="off"
          enterKeyHint="search"
          className="min-h-btn-md min-w-0 flex-1 self-stretch rounded-btn border border-hairline-strong bg-panel-sunken px-3 text-base text-fg placeholder:text-fg-muted"
          data-testid="search-input"
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery("")
              inputRef.current?.focus()
            }}
            className="min-h-11 rounded-btn px-2 py-1 text-body text-fg underline underline-offset-4 hover:no-underline"
            data-testid="search-clear"
          >
            Clear
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close search"
          data-testid="overlay-close"
          className="flex w-[62px] shrink-0 self-stretch items-center justify-center text-fg hover:bg-panel-raised"
        >
          <CloseIcon size={30} />
        </button>
      </div>

      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        data-testid="search-body"
      >
        <p className="sr-only" role="status" aria-live="polite">
          {statusText}
        </p>

        {!searching && !showRows ? (
          <>
          {recents.length > 0 && (
            <section aria-labelledby="search-recent" className="border-b border-hairline px-4 py-4 sm:px-6" data-testid="search-recent">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="search-recent" className="font-display text-section-title font-semibold">
                  Search again
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    clearRecentSearches()
                    inputRef.current?.focus()
                  }}
                  className="min-h-11 rounded-btn px-2 text-body text-fg underline underline-offset-4 hover:no-underline"
                  data-testid="search-recent-clear"
                >
                  Clear recent searches
                </button>
              </div>
              <ul className="mt-2 flex flex-wrap gap-2">
                {recents.map((term) => (
                  <li key={term} className="min-w-0 max-w-full">
                    <button
                      type="button"
                      onClick={() => {
                        setQuery(term)
                        inputRef.current?.focus()
                      }}
                      className="flex min-h-11 max-w-full items-center gap-2 rounded-btn border border-hairline-strong bg-panel px-3 text-left text-body text-fg hover:bg-panel-raised"
                      data-testid="search-recent-term"
                    >
                      <SearchIcon size={16} className="shrink-0 text-fg-muted" aria-hidden />
                      <span className="min-w-0 break-words">{term}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="grid small:grid-cols-[1fr_2fr]">
            <nav
              aria-label="Browse the menu"
              className="border-b border-hairline bg-panel px-6 py-4 text-fg small:border-b-0 small:border-r small:py-6"
            >
              <h2 className="font-display text-section-title font-semibold">Browse the menu</h2>
              <ul className="mt-3 flex flex-col gap-3 small:mt-5 small:gap-5">
                {quickLinks.map((link) => (
                  <li key={link.href}>
                    <LocalizedClientLink
                      href={link.href}
                      onClick={onClose}
                      className="rf-shell-label inline-flex min-h-11 min-w-11 items-center py-1 text-micro underline-offset-4 hover:underline"
                    >
                      {link.label}
                    </LocalizedClientLink>
                  </li>
                ))}
              </ul>
            </nav>
            <section aria-labelledby="search-featured" className="p-4 small:p-6">
              <h2 id="search-featured" className="mb-4 font-display text-section-title font-semibold">
                Featured picks
              </h2>
              <ul className="grid grid-cols-2 gap-4 xsmall:grid-cols-3 medium:grid-cols-4">
                {featured.map((item) => (
                  <li key={item.id}>
                    <ProductTile item={item} />
                  </li>
                ))}
              </ul>
            </section>
          </div>
          </>
        ) : (
          <div
            className="p-4 small:p-6"
            onClickCapture={(event) => {
              // Opening a result (or a related link) counts as a finished search for the recent list.
              if ((event.target as Element).closest("a")) rememberSearch(q)
            }}
          >
            {showRows && (
              <ul
                id={listId}
                role="listbox"
                aria-label="Suggestions"
                className="mb-6 flex flex-col"
                data-testid="search-suggestions"
              >
                {rows.map((row, index) => {
                  const isActive = index === active
                  const common = clx(
                    "flex min-h-[48px] w-full items-center gap-3 rounded-btn px-2 py-1.5 text-left",
                    isActive ? "bg-panel-raised" : "hover:bg-panel-raised"
                  )
                  return (
                    <li
                      key={row.id}
                      role="presentation"
                    >
                      {row.kind === "product" ? (
                        <a
                          id={`${listId}-${row.id}`}
                          role="option"
                          aria-selected={isActive}
                          href={`/${countryCode}/products/${row.handle}`}
                          onClick={(event) => {
                            if (isModifiedClick(event)) return
                            event.preventDefault()
                            openProduct(row.handle)
                          }}
                          className={common}
                          data-no-speculation
                          tabIndex={-1}
                        >
                          <span className="relative size-10 shrink-0 overflow-hidden rounded-btn bg-panel-sunken">
                            {row.thumbnail && (
                              <ProductPhoto
                                src={row.thumbnail}
                                alt=""
                                sizes="40px"
                                className="p-0.5"
                              />
                            )}
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate font-display text-body font-bold">
                              {row.label}
                            </span>
                            {row.brand && (
                              <span className="block truncate text-micro text-fg-muted">
                                {row.brand}
                              </span>
                            )}
                          </span>
                        </a>
                      ) : (
                        <LocalizedClientLink
                          id={`${listId}-${row.id}`}
                          role="option"
                          aria-selected={isActive}
                          href={row.href}
                          onClick={onClose}
                          className={common}
                          tabIndex={-1}
                        >
                          <span className="font-display text-body font-bold">{row.label}</span>
                          <span className="font-mono text-micro uppercase text-fg-muted">
                            {row.kind === "brand" ? "Brand" : "Category"}
                          </span>
                        </LocalizedClientLink>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}

            {status === "limited" && (
              <p role="alert" className="py-8 text-center text-base text-danger" data-testid="search-limited">
                {paused}
              </p>
            )}
            {status === "error" && (
              <p role="alert" className="py-8 text-center text-base text-danger" data-testid="search-error">
                {failed}
              </p>
            )}
            {status === "loading" && !current && !showRows && (
              <div aria-hidden className="rf-search-grid grid gap-4">
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="skeleton aspect-square w-full" />
                ))}
              </div>
            )}

            {current && (
              <div
                data-testid="search-results"
                data-mode-used={current.mode_used}
                data-parser={current.parser}
                aria-busy={stale || undefined}
              >
                <p className="mb-2 text-body" data-testid="search-count">
                  {stale ? "Searching" : `${current.total} result${current.total === 1 ? "" : "s"}`} for &quot;{q}&quot;
                </p>

                {fresh && current.explanation && (
                  <p className="mb-3 text-body font-medium" data-testid="search-explanation">
                    {current.explanation}
                  </p>
                )}

                {fresh && current.relaxed.length > 0 && (
                  <p
                    role="note"
                    className="mb-3 rounded-btn border border-hairline-strong bg-panel px-3 py-2 text-body"
                    data-testid="search-relaxed"
                  >
                    No exact matches. We changed these filters to show more products.{" "}
                    {current.relaxed.map((key) => filterNames.get(key)).filter(Boolean).join(", ")}
                  </p>
                )}

                {chips.length > 0 && (
                  <ul
                    className="mb-5 flex flex-wrap gap-2"
                    aria-label="Active search filters"
                    data-testid="search-chips"
                  >
                    {chips.map((chip) => (
                      <li key={chip.key}>
                        <button
                          type="button"
                          onClick={() => {
                            setQuery(chip.without)
                            inputRef.current?.focus()
                          }}
                          aria-label={`Remove filter ${chip.label}`}
                          data-testid="search-chip"
                          className="flex min-h-11 items-center gap-1.5 rounded-chip border border-hairline-strong bg-panel pl-3 pr-2 font-mono text-micro font-bold uppercase text-fg hover:bg-panel-raised"
                        >
                          {chip.label}
                          <CloseIcon size={14} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {fresh && current.unmapped.length > 0 && (
                  <p className="mb-4 text-note text-fg-muted" data-testid="search-unmapped">
                    We do not have effect data yet, so {current.unmapped.join(", ")} is not used
                    as a filter.
                  </p>
                )}

                {!stale && suggest?.q === q && (suggest.data.brands.length > 0 || suggest.data.categories.length > 0) && (
                  <ul className="mb-6 flex flex-wrap gap-2" aria-label="Related brands and categories">
                    {suggest.data.categories.map((c) => (
                      <li key={c.handle}>
                        <LocalizedClientLink
                          href={`/categories/${c.handle}`}
                          onClick={onClose}
                          className="inline-flex min-h-11 items-center rounded-chip border border-hairline-strong px-3 font-display text-body font-bold hover:bg-panel-raised"
                        >
                          {c.name}
                        </LocalizedClientLink>
                      </li>
                    ))}
                    {suggest.data.brands.map((b) => (
                      <li key={b.slug}>
                        <LocalizedClientLink
                          href={`/brands/${b.slug}`}
                          onClick={onClose}
                          className="inline-flex min-h-11 items-center rounded-chip border border-hairline-strong px-3 font-display text-body font-bold hover:bg-panel-raised"
                        >
                          {b.name}
                        </LocalizedClientLink>
                      </li>
                    ))}
                  </ul>
                )}

                {current.hits.length === 0 ? (
                  <p className="px-6 py-16 text-center text-base" data-testid="search-no-results">
                    Try one word like “flower” or just the brand.
                  </p>
                ) : (
                  <ul className="rf-search-grid grid gap-4">
                    {current.hits.map((hit) => (
                      <li key={hit.id}>
                        <SearchHitCard hit={hit} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export default SearchPanel
