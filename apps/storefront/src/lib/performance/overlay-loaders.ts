"use client"

import { createIntentLoader } from "./intent-loader"

export const shippingNudge = createIntentLoader(() => import("@modules/shipping/components/free-shipping-price-nudge"))
export const bagOverlay = createIntentLoader(() => Promise.all([
  import("@modules/bag/components/bag-modal"),
  shippingNudge.load(),
]).then(([bag]) => bag))
export const productOverlay = createIntentLoader(() => import("@modules/products/components/product-modal-host"))
export const searchPanel = createIntentLoader(() => import("@modules/layout/components/search/panel"))
export const overlayShell = createIntentLoader(() => import("@modules/common/components/overlay/content"))

export const menuPanel = createIntentLoader(() => import("@modules/layout/components/side-menu/panel"))
export const deliveryPanel = createIntentLoader(() => import("@modules/layout/components/delivery-pill/panel"))

export const filterSheet = createIntentLoader(() => import("@modules/store/components/catalog-browser/filter-sheet"))

export const toastRegion = createIntentLoader(() => import("@modules/common/components/toast-region"))

/** Started after the overlays above, once per session (never before load and idle). */
export const firstVisitPreload = createIntentLoader(() => import("@lib/performance/first-visit-preload"))
