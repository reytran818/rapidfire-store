import type { Metadata } from "next"
import { dashboardBlocksFrom, getShopInfo } from "@lib/data/shop-info"
import { Suspense, type ComponentProps } from "react"
import { retrieveCustomer } from "@lib/data/customer"
import { retrieveLoyalty } from "@lib/data/loyalty"
import { listOrdersPage, retrieveOrderTracking } from "@lib/data/orders"
import { buyAgainForRequest, forYouForRequest } from "@lib/data/personalization-server"
import { Navigation } from "@modules/account/templates/account-layout"
import Overview, { History } from "@modules/account/components/overview"
import { readDashboardOrders } from "@modules/account/components/overview/dashboard"
import RecentlyViewedSection from "@modules/personal/recently-viewed-section"
import ReferCard from "@modules/account/components/refer-card"
import RewardsPanel from "@modules/account/components/rewards-panel"
import { trackingEntries } from "@modules/order/components/tracking-details"
import RecRail from "@modules/products/components/rec-rail"

export const metadata: Metadata = {
  title: "Account",
  description: "Overview of your account activity.",
  robots: { index: false, follow: false },
}

async function Tracking({ id }: { id: string }) {
  const links = trackingEntries(await retrieveOrderTracking(id).catch(() => []))
  return links.map(({ url, carrier }, i) => (
    <a key={url} href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4" data-testid="tracking-link">
      Track {carrier || "package"}{links.length > 1 && ` ${i + 1}`}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  ))
}

async function Credit() {
  return <RewardsPanel loyalty={await retrieveLoyalty().catch(() => null)} />
}

// The dashboard knows which rails have cards before rendering. Import the rail directly:
// sharing the deferred entry with the product page makes it download duplicate card code.
function DashboardRail({ id, ...props }: Pick<ComponentProps<typeof RecRail>, "cards" | "label" | "priority"> & { id: string }) {
  if (!props.cards.length) return null
  return (
    <section className="min-w-0" aria-labelledby={id} data-testid={`rec-section-${id}`}>
      <h2 className="mb-4 text-section-title font-bold" id={id}>{props.label}</h2>
      <RecRail {...props} />
    </section>
  )
}

async function Discover() {
  const picks = await forYouForRequest().catch(() => null)
  if (!picks?.personalized || !picks.items.length) return null
  return <DashboardRail id="for-you" label="Picks for you" cards={picks.items} />
}

export default async function OverviewTemplate() {
  const customer = await retrieveCustomer().catch(() => null)
  if (!customer) return null
  // Resolve the two primary sections together so receipts never move down as cards arrive.
  const [history, purchases, info] = await Promise.all([
    readDashboardOrders(listOrdersPage).catch(() => null),
    buyAgainForRequest().catch(() => null),
    getShopInfo(),
  ])
  return (
    <Overview customer={customer} navigation={<Navigation customer={customer} />}>
      <History
        history={history}
        blocks={dashboardBlocksFrom(info)}
        tracking={history?.hero && <Suspense><Tracking id={history.hero.id} /></Suspense>}
        buyAgain={purchases && (
          <DashboardRail id="buy-again" label="Buy it again" cards={purchases.items.slice(0, 6)} priority={!history?.hero} />
        )}
        credit={<Suspense><Credit /></Suspense>}
        refer={<Suspense><ReferCard /></Suspense>}
        suggestions={<Suspense><Discover /></Suspense>}
        viewed={<RecentlyViewedSection />}
      />
    </Overview>
  )
}
