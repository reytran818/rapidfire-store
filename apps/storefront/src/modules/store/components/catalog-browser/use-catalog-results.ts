"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import type { CardItem } from "@lib/data/catalog"
import type { Filters } from "@lib/util/catalog-filters"
import { serializeFilters } from "@lib/util/catalog-filters"
import { CatalogPage, CatalogScope, PAGE_SIZE } from "@lib/util/catalog-page"
import { useEffect, useRef, useState } from "react"
import { appendPage, resultsView } from "./results-state"
import { ListingReadError, loadDegraded, retryAfterMs } from "./degraded-load"

/**
 * The results of a listing. The page was rendered once for everybody with the default view (newest first, no filter),
 * so that view is `initial` and costs nothing. Any other filter, sort or search, and every "Load more", asks
 * `/api/catalog` for one page; answers are remembered per filter state so going back is instant. While a new answer is
 * on its way the previous results stay in place (dimmed by the caller), so nothing jumps.
 */
export type CatalogResults = {
  page: CatalogPage
  items: CardItem[]
  /** True while a first page is pending or the shown results do not match the URL. */
  loading: boolean
  /** True after a failed fetch for a new filter state: the tiles on screen belong to the previous one. */
  unknown: boolean
  loadingMore: boolean
  error: boolean
  hasMore: boolean
  loadMore: () => void
  retry: () => void
}

const get = (countryCode: string, scope: CatalogScope, key: string, offset: number, signal: AbortSignal): Promise<CatalogPage> => {
  const params = new URLSearchParams(key)
  params.set("cc", countryCode)
  params.set("scope", scope)
  params.set("offset", String(offset))
  params.set("limit", String(PAGE_SIZE))
  return fetch(`/api/catalog?${params}`, { signal }).then((res) => {
    if (!res.ok) throw new ListingReadError(res.status, retryAfterMs(res.headers?.get?.("retry-after") ?? null))
    return res.json()
  })
}

const entry = (page: CatalogPage, nextOffset = page.offset + page.items.length) => ({
  page, nextOffset, expiresAt: Date.now() + 15_000,
})
const remember = (cache: Map<string, ReturnType<typeof entry>>, at: string, value: ReturnType<typeof entry>) => {
  cache.delete(at)
  cache.set(at, value)
  if (cache.size > 24) cache.delete(cache.keys().next().value!)
}

export function useCatalogResults({
  countryCode,
  scope,
  filters,
  initial,
}: {
  countryCode: string
  scope: CatalogScope
  filters: Filters
  initial: CatalogPage
}): CatalogResults {
  const filterKey = serializeFilters(filters)
  const key = `${countryCode}:${scope}:${filterKey}`
  // A listing the server could not read (`unavailable`, or `stale`: the last good listing) is not remembered: the
  // default view is asked for at once, spread and retried once (degraded-load.ts).
  const degraded = initial.unavailable === true || initial.stale === true
  const cache = useRef(new Map(degraded ? [] : [[`${countryCode}:${scope}:`, entry(initial)]]))
  // Only the first, automatic load of a degraded page is spread and retried; anything the shopper asks for is not.
  const automatic = useRef(degraded)
  const [shown, setShown] = useState({ key: `${countryCode}:${scope}:`, ...entry(initial) })
  const [failed, setFailed] = useState<{ key: string; more: boolean } | null>(null)
  const [pendingFirst, setPendingFirst] = useState(false)
  const firstRequest = useRef<AbortController | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const requests = useRequestGeneration([key, attempt])
  const moreRequest = useRef<AbortController | null>(null)

  useEffect(() => {
    const current = requests.begin()
    moreRequest.current?.abort()
    moreRequest.current = null
    setLoadingMore(false)
    setFailed(null)
    setPendingFirst(false)
    const cached = cache.current.get(key)
    if (cached && cached.expiresAt > Date.now()) {
      setShown({ key, ...cached })
      return () => {
        moreRequest.current?.abort()
        moreRequest.current = null
      }
    }
    cache.current.delete(key)
    const abort = new AbortController()
    firstRequest.current = abort
    setPendingFirst(true)
    const read = () => get(countryCode, scope, filterKey, 0, abort.signal)
    const spread = automatic.current && key === `${countryCode}:${scope}:` && attempt === 0
    automatic.current = false
    ;(spread ? loadDegraded(read, abort.signal) : read())
      .then((page) => {
        if (abort.signal.aborted || !current()) return
        const value = entry(page)
        remember(cache.current, key, value)
        setShown({ key, ...value })
      })
      .catch(() => {
        if (!abort.signal.aborted && current()) setFailed({ key, more: false })
      })
      .finally(() => {
        if (!current() || firstRequest.current !== abort) return
        firstRequest.current = null
        setPendingFirst(false)
      })
    return () => {
      abort.abort()
      if (firstRequest.current === abort) firstRequest.current = null
      moreRequest.current?.abort()
      moreRequest.current = null
    }
  }, [filterKey, key, countryCode, scope, attempt, requests])

  const loadMore = () => {
    const { key: at, page: base, nextOffset } = shown
    if (firstRequest.current || moreRequest.current || at !== key || nextOffset >= base.total) return
    const current = requests.begin()
    const abort = new AbortController()
    moreRequest.current = abort
    setLoadingMore(true)
    setFailed(null)
    get(countryCode, scope, filterKey, nextOffset, abort.signal)
      .then((next) => {
        if (abort.signal.aborted || !current() || cache.current.get(at)?.page !== base) return
        const page = appendPage(base, next)
        // The server cursor counts rows consumed, including duplicates removed from the displayed tiles.
        // Appending fresh rows must not renew the lifetime of prices already on screen.
        const value = { ...entry(page, next.offset + next.items.length), expiresAt: shown.expiresAt }
        remember(cache.current, at, value)
        setShown({ key: at, ...value })
      })
      .catch(() => {
        if (!abort.signal.aborted && current()) setFailed({ key: at, more: true })
      })
      .finally(() => {
        if (!current() || moreRequest.current !== abort) return
        moreRequest.current = null
        setLoadingMore(false)
      })
  }

  const view = resultsView(shown.key, key, failed?.key ?? null, pendingFirst)
  return {
    page: shown.page,
    items: shown.page.items,
    ...view,
    // No count, heading or "no results" for a listing the server could not read, until the browser's own read answers.
    unknown: view.unknown || shown.page.unavailable === true,
    error: failed?.key === key,
    loadingMore,
    hasMore: shown.nextOffset < shown.page.total,
    loadMore,
    retry: () => {
      if (failed?.key === key && failed.more) loadMore()
      else {
        cache.current.delete(key)
        setAttempt((n) => n + 1)
      }
    },
  }
}
