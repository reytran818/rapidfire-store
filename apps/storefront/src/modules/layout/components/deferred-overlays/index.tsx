"use client"

import { useBag } from "@lib/context/bag-context"
import { useAgeOk } from "@lib/hooks/use-age-ok"
import { PRODUCT_PARAM } from "@lib/hooks/use-url-overlay"
import { bagOverlay, deliveryPanel, filterSheet, firstVisitPreload, menuPanel, overlayShell, productOverlay, searchPanel, shippingNudge, toastRegion } from "@lib/performance/overlay-loaders"
import dynamic from "next/dynamic"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { useShell } from "@lib/context/shell-context"
import { useAskShellForOptions } from "@lib/hooks/use-ask-shell-for-options"
import { useParams, useRouter } from "next/navigation"
import { useEffect, useRef, useState } from "react"

const FreeShippingPriceNudge = dynamic(shippingNudge.load, { ssr: false })
const BagModal = dynamic(bagOverlay.load, { ssr: false })
const ProductModalHost = dynamic(productOverlay.load, { ssr: false })

/** Keep providers eager and each overlay mounted after its first open, preserving local state. */
export default function DeferredOverlays() {
  const bag = useBag()
  const cart = bag.cart
  const { shippingOptions } = useShell()
  const params = useSearchParams()
  const ageOk = useAgeOk()
  const productOpen = ageOk && !!params.get(PRODUCT_PARAM)
  const [bagMounted, setBagMounted] = useState(false)
  const [productMounted, setProductMounted] = useState(false)
  const router = useRouter()
  const countryCode = useParams().countryCode as string
  const preloadWith = useRef({ router, countryCode })
  preloadWith.current = { router, countryCode }

  useEffect(() => { if (bag.isOpen) setBagMounted(true) }, [bag.isOpen])
  useAskShellForOptions(bag.isOpen, !!cart, shippingOptions.length)
  useEffect(() => { if (productOpen) setProductMounted(true) }, [productOpen])

  useEffect(() => {
    if (!ageOk) return
    const onIntent = (event: Event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest("[data-bag-target]")) bagOverlay.warm()
      if (target.closest('[data-testid="product-wrapper"], [data-testid="search-hit"]')) productOverlay.warm()
      if (target.closest('[data-testid="nav-search-button"], [data-testid="tab-search"]')) searchPanel.warm()
      if (target.closest('[aria-haspopup="dialog"], [data-testid="product-wrapper"], [data-testid="search-hit"]')) overlayShell.warm()
    }
    const events = ["pointerover", "pointerdown", "focusin"]
    events.forEach((event) => document.addEventListener(event, onIntent, { capture: true, passive: true }))

    // Wait for load, then one idle slot per overlay so prefetch cannot contend with the LCP image. The two that are typed in come
    // with the shell: an iPhone opens its keyboard only when their code is here before the tap (common/components/overlay/first-field).
    let cancelled = false
    let paint = 0
    let idle: number | undefined
    let timer: number | undefined
    let stopPreload: (() => void) | undefined
    // After the overlay code, once per session and only on the page it started on: the first-visit preload of the next
    // pages (lib/performance/first-visit-preload).
    const landing = location.pathname
    const preload = () => {
      void firstVisitPreload.load().then((m) => {
        if (!cancelled) stopPreload = m.runFirstVisitPreload(preloadWith.current.router, preloadWith.current.countryCode, landing)
      }).catch(() => {})
    }
    // A visible tile opens a sheet. Load its code alongside the input panels
    // so the first touch can start the detail request without another round trip.
    const loaders = [[overlayShell, searchPanel, deliveryPanel], [bagOverlay], [menuPanel], [filterSheet], [toastRegion]]
    loaders[document.querySelector(".rf-catalog-card, .rf-search-hit") ? 0 : 1].push(productOverlay)
    const next = () => {
      if (cancelled) return
      if (!loaders.length) return preload()
      const warm = () => {
        if (cancelled) return
        void Promise.all(loaders.shift()!.map((part) => part.load())).catch(() => {}).then(next)
      }
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(warm)
      else timer = window.setTimeout(warm, 1000)
    }
    const afterPaint = () => {
      paint = window.requestAnimationFrame(() => {
        paint = window.requestAnimationFrame(next)
      })
    }
    if (document.readyState === "complete") afterPaint()
    else window.addEventListener("load", afterPaint, { once: true })
    return () => {
      cancelled = true
      stopPreload?.()
      events.forEach((event) => document.removeEventListener(event, onIntent, true))
      window.removeEventListener("load", afterPaint)
      window.cancelAnimationFrame(paint)
      if (idle !== undefined) window.cancelIdleCallback(idle)
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [ageOk])

  return <>
    {/* The provider can update before this boundary hydrates; mount after its own commit. */}
    {bagMounted && <BagModal nudge={cart ? <FreeShippingPriceNudge cart={cart} shippingOptions={shippingOptions} /> : undefined} />}
    {(productOpen || productMounted) && <ProductModalHost />}
  </>
}
