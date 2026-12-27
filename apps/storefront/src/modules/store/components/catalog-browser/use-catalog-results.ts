"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import type { CardItem } from "@lib/data/catalog"
import type { Filters } from "@lib/util/catalog-filters"
import { serializeFilters } from "@lib/util/catalog-filters"
import { CatalogPage, CatalogScope, PAGE_SIZE } from "@lib/util/catalog-page"
import { useCallback, useEffect, useRef, useState } from "react"
import { appendPage, resultsView } from "./results-state"
import { ListingReadError, loadDegraded, retryAfterMs } from "./degraded-load"

/**
 * The results of a listing. The page was rendered once for everybody with the default view (newest first, no filter),
 * so that view is `initial` and costs nothing. Any other filter, sort or search, and every "Load more", asks
 * `/api/catalog` for one page; answers are remembered per filter state so going back is instant. While a new answer is
 * on its way the previous results stay in place, so nothing jumps.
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

const entry = (page: CatalogPage) => ({
  page, nextOffset: page.offset + page.items.length, expiresAt: Date.now() + 15_000,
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
  const prefix = `${countryCode}:${scope}:`
  const key = prefix + filterKey
  // A listing the server could not read (`unavailable`, or `stale`: the last good listing) is not remembered: the
  // default view is asked for at once, spread and retried once (degraded-load.ts).
  const degraded = initial.unavailable === true || initial.stale === true
  const cache = useRef(new Map(degraded ? [] : [[prefix, entry(initial)]]))
  // Only the first, automatic load of a degraded page is spread and retried; anything the shopper asks for is not.
  const automatic = useRef(degraded)
  const [shown, setShown] = useState({ key: prefix, ...entry(initial) })
  const [failed, setFailed] = useState<{ key: string; more: boolean } | null>(null)
  const [pending, setPending] = useState<"first" | "more" | null>(null)
  const [attempt, setAttempt] = useState(0)
  const requests = useRequestGeneration([key, attempt])
  // An append and a first page must never run together, even during a refresh of the same filter.
  const active = useRef<AbortController | null>(null)
  const load = useCallback(async (base?: typeof shown) => {
    if (active.current || (base && cache.current.get(key)?.page !== base.page)) return
    const current = requests.begin()
    const abort = new AbortController()
    active.current = abort
    setPending(base ? "more" : "first")
    setFailed(null)
    const read = () => get(countryCode, scope, filterKey, base?.nextOffset ?? 0, abort.signal)
    const spread = automatic.current && !filterKey && !attempt && !base
    automatic.current = false
    try {
      const next = await (spread ? loadDegraded(read, abort.signal) : read())
      if (!current()) return
      // Count all server rows (even duplicates), without renewing the older prices.
      const value = base
        ? { page: appendPage(base.page, next), nextOffset: next.offset + next.items.length, expiresAt: base.expiresAt }
        : entry(next)
      remember(cache.current, key, value)
      setShown({ key, ...value })
    } catch {
      if (current()) setFailed({ key, more: !!base })
    } finally {
      if (current()) {
        active.current = null
        setPending(null)
      }
    }
  }, [key, countryCode, scope, filterKey, attempt, requests])

  useEffect(() => {
    const cached = cache.current.get(key)
    if (cached && cached.expiresAt > Date.now()) {
      setFailed(null)
      setPending(null)
      setShown({ key, ...cached })
    } else {
      cache.current.delete(key)
      void load()
    }
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [key, load])

  const view = resultsView(shown.key, key, failed?.key ?? null, pending === "first")
  const unknown = view.unknown || shown.page.unavailable === true
  const hasMore = !unknown && !view.loading && shown.nextOffset < shown.page.total
  const loadMore = () => {
    if (hasMore) void load(shown)
  }
  return {
    page: shown.page,
    items: shown.page.items,
    ...view,
    // No count, heading or "no results" for a listing the server could not read, until the browser's own read answers.
    unknown,
    error: failed?.key === key,
    loadingMore: pending === "more",
    hasMore,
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
