"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { loadProduct, peekProduct } from "@lib/data/product-cache"
import { useAgeOk } from "@lib/hooks/use-age-ok"
import type { DetailProduct } from "@lib/util/product-detail"
import Overlay from "@modules/common/components/overlay"
import OverlayBar from "@modules/common/components/overlay/bar"
import ActionButton from "@modules/design/components/action-button"
import { CloseIcon } from "@modules/design/components/icons"
import { useParams } from "next/navigation"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { useEffect, useRef, useState } from "react"
import { PRODUCT_PARAM, useUrlOverlay } from "@lib/hooks/use-url-overlay"
import ProductDetail from "../product-detail"

// `failed`: the read itself failed (timeout, 503). Not the same as a miss: the sheet offers Try again.
type Loaded = { handle: string; product: DetailProduct | null; failed?: boolean }

/**
 * Renders the product modal whenever the URL carries ?product=<handle>.
 * It waits for the age gate, so a shared link never opens a modal behind it.
 */
export default function ProductModalHost() {
  const params = useSearchParams()
  const overlay = useUrlOverlay()
  const { countryCode } = useParams() as { countryCode: string }
  const ageOk = useAgeOk()

  const handle = params.get(PRODUCT_PARAM)
  const open = !!handle && ageOk

  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const lastHandle = useRef<string | null>(null)
  if (handle) lastHandle.current = handle
  const shownHandle = handle ?? lastHandle.current

  // Try again belongs to the product it was pressed on, and only until it answers: the next product, a reopened
  // product and the same product after a successful retry all ask normally (cache first, device copy allowed), so
  // one retry never forces a sheet onto the network. `retryTick` only re-runs the load; `networkFor` says which
  // product that load must take from the server.
  const [retryTick, setRetryTick] = useState(0)
  const networkFor = useRef<string | null>(null)
  const requests = useRequestGeneration([handle, ageOk, countryCode, retryTick])
  // While Try again runs the failure panel stays, so the focused button is never removed (WCAG 2.4.3).
  const [retrying, setRetrying] = useState<string | null>(null)
  const focusTitleAfterRetry = useRef(false)
  useEffect(() => {
    // Another product, or the sheet closed: no retry carries over, and no button stays busy.
    focusTitleAfterRetry.current = false
    networkFor.current = null
    setRetrying(null)
  }, [handle])
  useEffect(() => {
    const current = requests.begin()
    if (!handle || !ageOk) return
    const network = networkFor.current === handle
    if (!network) {
      // A normal opening never shows an earlier failure of this product while it asks again.
      setLoaded((l) => (l && l.handle === handle && l.failed ? null : l))
    }
    // Warm cache (tile hover/touch) or a short-lived earlier load: instant.
    const cached = network ? undefined : peekProduct(handle)
    if (cached !== undefined) {
      setLoaded({ handle, product: cached })
      setRetrying(null)
      return
    }
    // Try again asks the server (never a device copy).
    loadProduct(handle, countryCode, network ? { network: true } : undefined)
      .catch(() => ({ product: null, stale: false, failed: true }))
      .then(({ product, stale, failed }: { product: DetailProduct | null; stale: boolean; failed?: boolean }) => {
        if (!current()) return
        // A retry that answered ends the retry: later openings of this product ask normally again.
        if (network && !failed && networkFor.current === handle) networkFor.current = null
        setLoaded({ handle, product, failed })
        setRetrying(null)
        // The service worker answered from the device (network down or slow):
        // ask the server again and show its price and stock as soon as they come.
        if (stale) {
          loadProduct(handle, countryCode, { network: true })
            .then((fresh) => {
              if (current()) setLoaded({ handle, product: fresh.product })
            })
            .catch(() => {})
        }
      })
    return () => {
      requests.invalidate()
    }
  }, [handle, ageOk, countryCode, retryTick, requests])

  const close = () => overlay.close(PRODUCT_PARAM)
  const retry = () => {
    if (!handle || retrying === handle) return
    setRetrying(handle)
    focusTitleAfterRetry.current = true
    networkFor.current = handle
    setRetryTick((n) => n + 1)
  }

  // A warm cache answers in the same render (no skeleton frame before the photo morphs in).
  const warm = shownHandle ? peekProduct(shownHandle) : undefined
  const ready: Loaded | null =
    loaded && loaded.handle === shownHandle
      ? loaded
      : warm !== undefined && shownHandle
      ? { handle: shownHandle, product: warm }
      : null
  const product = ready?.product ?? null

  // A retry that loads the product moves focus to its title, inside the sheet, instead of letting it fall out.
  useEffect(() => {
    if (!product || !focusTitleAfterRetry.current) return
    focusTitleAfterRetry.current = false
    const title = document.querySelector<HTMLElement>('[data-testid="product-modal"] [data-testid="product-title"]')
    if (!title) return
    if (!title.hasAttribute("tabindex")) title.setAttribute("tabindex", "-1")
    title.focus({ preventScroll: true })
  }, [product])

  const closeButton = (
    <button
      type="button"
      onClick={close}
      aria-label="Close"
      data-testid="product-modal-close"
      className="rf-product-utility rf-product-close absolute z-close"
    >
      <CloseIcon size={20} />
    </button>
  )

  return (
    <Overlay
      open={open}
      onClose={close}
      size="product"
      bare
      label={product?.title ?? "Product details"}
      data-testid="product-modal"
    >
      {!ready ? (
        <div className="relative min-h-0 flex-1 overflow-y-auto" aria-busy="true">
          {closeButton}
          <div className="rf-product-loading flex flex-col small:flex-row">
            <div className="order-2 flex flex-1 flex-col gap-3 p-5 small:w-[48%] small:p-6">
              <div className="skeleton h-4 w-16" />
              <div className="skeleton h-8 w-3/4" />
              <div className="skeleton h-5 w-24" />
              <div className="skeleton mt-4 h-10 w-40" />
            </div>
            <div className="order-1 small:w-[52%]">
              <div className="skeleton aspect-square w-full" />
            </div>
          </div>
        </div>
      ) : !product && ready.failed ? (
        <div role="status" className="relative flex flex-1 flex-col items-center justify-center gap-4 px-modal-pad py-16 text-center">
          {closeButton}
          <p className="font-display text-section-title font-bold">
            We could not load this product
          </p>
          <p className="text-body text-fg-muted">
            The menu is slow to answer right now. Please try again.
          </p>
          <ActionButton
            onClick={retry}
            aria-busy={retrying === shownHandle || undefined}
            aria-disabled={retrying === shownHandle || undefined}
          >
            {retrying === shownHandle ? "Trying again..." : "Try again"}
          </ActionButton>
        </div>
      ) : !product ? (
        <div className="relative flex flex-1 flex-col items-center justify-center gap-4 px-modal-pad py-16 text-center">
          {closeButton}
          <p className="font-display text-section-title font-bold">
            This product is not available
          </p>
          <p className="text-body text-fg-muted">
            It may have been removed from the menu.
          </p>
          <ActionButton onClick={close}>Back to the menu</ActionButton>
        </div>
      ) : (
        <ProductDetail
          key={product.id}
          product={product}
          mode="modal"
          orderingDisabled={process.env.NEXT_PUBLIC_DEMO_MODE === "true"}
          onClose={close}
          Bar={OverlayBar}
        />
      )}
    </Overlay>
  )
}
