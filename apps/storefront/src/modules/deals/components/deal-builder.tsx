"use client"

import { addBundleToBag } from "@lib/bag/bundles"
import { useToast } from "@lib/context/toast-context"
import { getDealBuilder, quoteBundle, type BundleQuote, type DealView } from "@lib/data/deals"
import { useRequestGeneration } from "@lib/hooks/use-request-generation"
import { SIZE_LABEL_CLASS } from "@lib/util/size-label-class"
import { BAG_PARAM, useUrlOverlay } from "@lib/hooks/use-url-overlay"
import { useRouteRefresh } from "@lib/revalidation/route-refresh"
import Panel from "@modules/design/components/panel"
import Stepper from "@modules/design/components/stepper"
import { type MouseEvent, type ReactNode, Suspense, useEffect, useId, useMemo, useState } from "react"
import DealReceipt from "./deal-receipt"
import { dealCategoryName, filterDealProducts, type DealFilters } from "./presentation"

const storageKey = (dealId: string, variation: number) => `rf_deal_picks_v1:${dealId}:${variation}`
const emptyFilters: DealFilters = { search: "", brand: "", category: "", sort: "name" }
const noBrandNames: Record<string, string> = {}
const quoteFallback = "We could not price that bundle. Please try again."
const arrivingDetails = (
  <>
    <span className="rf-deal-v2-photo bg-panel-raised" />
    <span className="min-h-4 w-3/4 bg-panel-raised" />
  </>
)

export type DealBuilderSlots = {
  heading: ReactNode
  skeleton: ReactNode
  categoryNote: ReactNode
  unavailable: ReactNode
  sortOptions: ReactNode
  nextIcon: ReactNode
  receiptIcon: ReactNode
  boltIcon: ReactNode
}

/** When a press disables the pressed button, keep focus on the other quantity button. */
function keepFocus(event: MouseEvent<HTMLButtonElement>) {
  const group = event.currentTarget.parentElement!
  requestAnimationFrame(() => {
    if (!group.querySelector(":enabled:focus")) group.querySelector<HTMLButtonElement>(":enabled")?.focus()
  })
}

function readPicks(key: string): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(key)
    const parsed = raw ? (JSON.parse(raw) as Record<string, number>) : {}
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

function writePicks(key: string, picks: Record<string, number>) {
  try {
    if (Object.keys(picks).length) window.localStorage.setItem(key, JSON.stringify(picks))
    else window.localStorage.removeItem(key)
  } catch {
    // Picks are optional on devices that block storage.
  }
}

function FilterChips({
  label,
  value,
  options,
  choose,
}: {
  label: string
  value: string
  options: { value: string; label: string }[]
  choose: (value: string) => void
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-note font-bold">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            className="rf-deal-v2-filter-chip"
            onClick={() => choose(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

/** Selection and persistence stay local. Quote and add use the server's existing bundle endpoints. */
export default function DealBuilder({
  deal,
  countryCode,
  slots,
}: {
  deal: DealView
  countryCode: string
  slots: DealBuilderSlots
}) {
  const refreshRoute = useRouteRefresh()
  const toast = useToast()
  const { open } = useUrlOverlay()
  const id = useId()
  const [variationIndex, setVariationIndex] = useState(
    Math.min(deal.default_variation_index, Math.max(0, deal.variations.length - 1))
  )
  const variation = deal.variations[variationIndex]
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof getDealBuilder>>>(null)
  const products = catalog?.products ?? null
  const brandNames = catalog?.brandNames ?? noBrandNames
  const brands = catalog?.brands ?? []
  const [loadError, setLoadError] = useState<string | null>(null)
  const [picks, setPicks] = useState<Record<string, number>>({})
  const [filters, setFilters] = useState(emptyFilters)
  const [quote, setQuote] = useState<BundleQuote | null>(null)
  const [quoteAttempt, setQuoteAttempt] = useState(0)
  const [adding, setAdding] = useState(false)
  const [added, setAdded] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const quoteRequests = useRequestGeneration([products, picks, deal.id, variationIndex, variation.total_units, quoteAttempt])
  const productRequests = useRequestGeneration([deal.id, variationIndex, variation.total_units, reloadKey])
  const addRequests = useRequestGeneration([deal.id, variationIndex, picks])

  useEffect(() => { setAdding(false) }, [deal.id, variationIndex, picks])

  const total = variation.total_units
  const picked = Object.values(picks).reduce((a, b) => a + b, 0)
  const remaining = total - picked
  const complete = !!products?.length && !loadError && picked === total && total > 0

  useEffect(() => {
    const current = productRequests.begin()
    setCatalog(null)
    setLoadError(null)
    setQuote(null)
    setAddError(null)
    void getDealBuilder(deal.id, variationIndex).catch(() => null).then((result) => {
      if (!current()) return
      if (!result) {
        setLoadError("This deal could not be loaded. Please try again in a moment.")
        return
      }
      const saved = readPicks(storageKey(deal.id, variationIndex))
      const ok: Record<string, number> = {}
      let used = 0
      for (const p of result.products) {
        const q = Math.min(Number(saved[p.product_id] ?? 0), p.max_units, total - used)
        if (q > 0) {
          ok[p.product_id] = q
          used += q
        }
      }
      setCatalog(result)
      setPicks(ok)
    })
    return () => {
      productRequests.invalidate()
    }
  }, [deal.id, variationIndex, total, reloadKey, productRequests])

  const setPick = (productId: string, next: number) => {
    setQuote(null)
    setAddError(null)
    setAdded(false)
    setPicks((current) => {
      const copy = { ...current }
      if (next <= 0) delete copy[productId]
      else copy[productId] = next
      writePicks(storageKey(deal.id, variationIndex), copy)
      return copy
    })
  }

  // Every displayed receipt belongs to this completed selection and request generation.
  useEffect(() => {
    const current = quoteRequests.begin()
    if (!complete) return
    void quoteBundle({
      dealId: deal.id,
      variationIndex,
      selections: Object.entries(picks).map(([product_id, quantity]) => ({ product_id, quantity })),
    }).then((result) => {
      if (!current()) return
      if (result.ok && (!result.complete ||
        !Number.isSafeInteger(result.total_cents) || result.total_cents <= 0 ||
        !Number.isSafeInteger(result.list_cents) || result.list_cents <= 0
      )) {
        setQuote({ ok: false, message: quoteFallback })
      } else {
        setQuote(result)
      }
    }).catch(() => {
      if (current()) setQuote({ ok: false, message: quoteFallback })
    })
  }, [picks, complete, deal.id, variationIndex, quoteAttempt, quoteRequests])

  const priced = complete && quote?.ok && quote.complete ? quote : null
  const add = async () => {
    if (!priced || adding) return
    const current = addRequests.begin()
    setAdding(true)
    setAddError(null)
    try {
      const result = await addBundleToBag({
        countryCode,
        dealId: deal.id,
        variationIndex,
        selections: Object.entries(picks).map(([product_id, quantity]) => ({ product_id, quantity })),
      })
      // About the cart that was there before, so it is told wherever the shopper is by now.
      if (result.notice) toast.show({ message: result.notice, duration: 7000 })
      if (!current()) return
      if (!result.ok) {
        setAddError(result.message)
        return
      }
      writePicks(storageKey(deal.id, variationIndex), {})
      setQuote(null)
      setPicks({})
      setAdded(true)
      toast.show({ message: `${result.title} added to your cart`, tone: "success" })
      open(BAG_PARAM, "1")
      refreshRoute()
    } catch {
      if (current()) setAddError("We could not add that bundle. Please try again.")
    } finally {
      if (current()) setAdding(false)
    }
  }

  const visible = useMemo(() => filterDealProducts(products ?? [], filters, brandNames), [products, filters, brandNames])
  const categories = variation.category_handle ? [variation.category_handle] : deal.category_handles
  const activeFilters = !!(filters.brand || filters.category || filters.sort !== "name")

  return (
    <div className="rf-deal-v2-builder" data-testid="deal-builder">
      <div className="rf-deal-v2-tray">
        {deal.variations.length > 1 && (
          <div role="group" aria-label="Bundle size" className="flex flex-wrap gap-2 rounded-panel bg-band p-2">
            {deal.variations.map((v) => (
              <button
                key={v.index}
                type="button"
                aria-pressed={v.index === variationIndex}
                disabled={adding}
                className={`rf-deal-v2-variation ${SIZE_LABEL_CLASS}`}
                onClick={() => {
                  if (v.index === variationIndex) return
                  setCatalog(null)
                  setPicks({})
                  setQuote(null)
                  setAddError(null)
                  setAdded(false)
                  setFilters(emptyFilters)
                  setVariationIndex(v.index)
                }}
                data-testid="deal-variation"
              >
                {v.label}
              </button>
            ))}
          </div>
        )}

        {categories.length > 1 && slots.categoryNote}

        {!!products?.length && (
          <div className="rf-deal-v2-filters">
            <label className="rf-deal-v2-search">
              <span className="text-note font-bold">Search products</span>
              <input
                type="search"
                value={filters.search}
                onChange={(event) => setFilters({ ...filters, search: event.target.value })}
                placeholder="Name or brand"
              />
            </label>
            <details className="rf-deal-v2-filter-options">
              <summary className="rf-deal-v2-filter-toggle">Filter &amp; sort{activeFilters ? " (active)" : ""}</summary>
              <div className="rf-deal-v2-filter-fields">
                {categories.length > 1 && (
                  <FilterChips
                    label="Categories"
                    value={filters.category}
                    options={[{ value: "", label: "All" }, ...categories.map((value) => ({ value, label: dealCategoryName(value) }))]}
                    choose={(category) => setFilters({ ...filters, category })}
                  />
                )}
                {brands.length > 0 && (
                  <FilterChips
                    label="Brands"
                    value={filters.brand}
                    options={[{ value: "", label: "All brands" }, ...brands]}
                    choose={(brand) => setFilters({ ...filters, brand })}
                  />
                )}
                <label className="grid max-w-full justify-items-start gap-2 text-note font-bold">
                  Sort
                  <select
                    value={filters.sort}
                    onChange={(event) => setFilters({ ...filters, sort: event.target.value as DealFilters["sort"] })}
                  >
                    {slots.sortOptions}
                  </select>
                </label>
              </div>
            </details>
          </div>
        )}

        <div className="rf-deal-v2-results" id={`${id}-products`} tabIndex={-1}>
          {slots.heading}
          {!!products?.length && <p className="text-note text-fg-muted">{visible.length} {visible.length === 1 ? "product" : "products"}</p>}
        </div>

        <a href={`#${id}-receipt`} className="rf-deal-v2-jump rf-deal-v2-review justify-self-start">Review bundle</a>

        {loadError ? (
          <div className="rf-deal-v2-load-error">
            <p role="alert" className="text-danger">{loadError}</p>
            <button type="button" className="min-h-11 font-bold underline" onClick={() => setReloadKey((k) => k + 1)} data-testid="deal-retry">
              Try again
            </button>
          </div>
        ) : products === null ? slots.skeleton : products.length === 0 ? slots.unavailable : visible.length === 0 ? (
          <div className="rf-deal-v2-no-results">
            <p>{activeFilters ? "No products match these filters." : "No product matches that search."}</p>
            <button type="button" className="min-h-11 font-bold underline" onClick={() => setFilters(emptyFilters)}>
              {activeFilters ? "Clear filters" : "Clear search"}
            </button>
          </div>
        ) : (
          <ul className="rf-deal-v2-products" aria-label="Products in this bundle" data-testid="deal-products">
            {visible.map((product) => {
              const qty = picks[product.product_id] ?? 0
              const atLimit = remaining <= 0 || qty >= product.max_units
              return (
                <Panel as="li" key={product.product_id} className="rf-deal-v2-product" data-testid="deal-product" data-picked={qty > 0 || undefined}>
                  {/* The server sends a row's picture and text in pieces that can arrive after the list. Only they wait;
                      without this boundary the whole builder is taken off the screen until the last piece is there. */}
                  <Suspense fallback={arrivingDetails}>{product.details}</Suspense>
                  <div className="rf-deal-v2-product-controls">
                    <div className="text-note text-fg-muted">
                      {qty > 0 && <p className="font-bold">{qty} picked</p>}
                      <p>Up to {product.max_units}</p>
                    </div>
                    <Stepper
                      variant="action"
                      className="rf-stepper-bounded ml-auto"
                      label={product.title}
                      quantity={qty}
                      minReached={adding || qty === 0}
                      maxReached={adding || atLimit}
                      onDecrease={(event) => {
                        keepFocus(event)
                        setPick(product.product_id, qty - 1)
                      }}
                      onIncrease={(event) => {
                        keepFocus(event)
                        setPick(product.product_id, qty + 1)
                      }}
                    />
                  </div>
                </Panel>
              )
            })}
          </ul>
        )}
      </div>
      <DealReceipt
        id={id}
        picked={picked}
        total={total}
        complete={complete}
        priced={priced}
        quoteError={complete && quote && !quote.ok ? quote.message : null}
        addError={addError}
        adding={adding}
        added={added}
        addIcon={slots.nextIcon}
        receiptIcon={slots.receiptIcon}
        boltIcon={slots.boltIcon}
        add={add}
        retry={() => {
          setQuote(null)
          setQuoteAttempt((value) => value + 1)
        }}
      />
    </div>
  )
}
