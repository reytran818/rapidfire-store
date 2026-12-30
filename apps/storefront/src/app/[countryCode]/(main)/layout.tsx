import { Metadata } from "next"

import { ShellBag } from "@lib/context/shell-bag"
import { ShellProvider } from "@lib/context/shell-context"
import { CatalogItem, listCatalogSlice, pickFeatured } from "@lib/data/catalog"
import { ToastProvider } from "@lib/context/toast-context"
import { getOrderMinimum } from "@lib/data/shop-info"
import { getBaseURL } from "@lib/util/env"
import DeferredOverlays from "@modules/layout/components/deferred-overlays"
import BannerStrip from "@modules/layout/components/banner-strip"
import CartMismatchGate from "@modules/layout/components/cart-mismatch-banner/gate"
import Footer from "@modules/layout/templates/footer"
import Nav from "@modules/layout/templates/nav"
import NavTransitions from "@modules/layout/components/nav-transitions"
import TabBar from "@modules/layout/components/tab-bar"
import InstallPrompt from "@modules/pwa/install-prompt"
import { ShellPwaRegister } from "@modules/pwa/shell-pwa-register"
import ShellReferralCapture from "@modules/affiliate/shell-referral-capture"
import SpeculationRules from "@modules/pwa/speculation-rules"
import ShellVisitorLink from "@modules/tracking/shell-visitor-link"
import { getTrackingConfig } from "@lib/tracking/config"
import ToastRegion from "@modules/common/components/toast-region/deferred"
import { Suspense } from "react"
import { browsingLevel, previewRobots, StreamedRoute } from "@modules/common/components/arcade/boundary"

export const metadata: Metadata = {
  metadataBase: new URL(getBaseURL()),
  robots: previewRobots(),
}

const UPSELL_SIZE = 12
/** Bag upsells are picked from the newest products only: one capped backend page, never the whole catalog. */
const UPSELL_POOL = 60

/**
 * The shell shared by every storefront page. It reads NO cookies, headers or shopper state: the catalog pages under it
 * are rendered once and served from the edge to everybody (lib/../cache-headers.js, docs/edge-caching.md). The bag, the
 * sign-in state and the signed-in rails arrive after hydration from /api/shell (lib/context/shell-context.tsx).
 */
export default async function PageLayout(props: {
  children: React.ReactNode
  params: Promise<{ countryCode: string }>
}) {
  const { countryCode } = await props.params
  // The minimum order the server enforces (Admin > Shop settings); a failed read keeps the shop's own variable.
  const [catalog, orderMinimum] = await Promise.all([
    listCatalogSlice(countryCode, { limit: UPSELL_POOL })
      .then((r) => r.items)
      .catch(() => [] as CatalogItem[]),
    getOrderMinimum(),
  ])
  const buyable = catalog.filter((i) => i.thumbnail && !i.soldOut)
  const upsellFeatured = pickFeatured(catalog, UPSELL_SIZE)
  const upsellCheap = [...buyable]
    .filter((i) => i.minPrice !== null)
    .sort((a, b) => (a.minPrice ?? 0) - (b.minPrice ?? 0))
    .slice(0, UPSELL_SIZE)

  return (
    <ShellProvider>
    <ToastProvider>
      <ShellBag orderMinimum={orderMinimum} upsellFeatured={upsellFeatured} upsellCheap={upsellCheap}>
        {/* Next focuses the first element of a layout it has just entered, which is this link when a shopper comes from
            checkout. Shown on `:focus` it covered the logo of the thank-you page; `:focus-visible` is for the keyboard only. */}
        <a
          href="#main-content"
          className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:left-2 focus-visible:top-2 focus-visible:z-progress focus-visible:rounded-btn focus-visible:bg-fg focus-visible:px-4 focus-visible:py-3 focus-visible:text-canvas"
        >
          Skip to content
        </a>
        <Nav />
        <BannerStrip />
        <CartMismatchGate />
        <main id="main-content" tabIndex={-1} className="relative outline-none" data-rf-arcade={browsingLevel()}>
          <StreamedRoute>{props.children}</StreamedRoute>
        </main>
        <Footer />
        <Suspense fallback={null}>
          <DeferredOverlays />
        </Suspense>
        <TabBar />
        <ToastRegion />
        <NavTransitions />
        <InstallPrompt />
        <ShellPwaRegister />
        <ShellVisitorLink enabled={getTrackingConfig().enabled} />
        <Suspense fallback={null}>
          <ShellReferralCapture />
        </Suspense>
        <SpeculationRules />
      </ShellBag>
    </ToastProvider>
    </ShellProvider>
  )
}
