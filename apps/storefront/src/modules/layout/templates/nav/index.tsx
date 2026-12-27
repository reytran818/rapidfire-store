import { getCatalogMeta } from "@lib/data/catalog"
import { listDeals } from "@lib/data/deals-public"
import { orderCategories } from "@lib/util/categories"
import AccountButton from "@modules/layout/components/account-button"
import BagButton from "@modules/layout/components/bag-button"
import DeliveryPill from "@modules/layout/components/delivery-pill"
import HeaderLead from "@modules/layout/components/header-lead"
import LocalizedClientLink from "@modules/common/components/localized-client-link/shell"
import Logo from "@modules/layout/components/logo"
import MeasuredBlock from "@modules/layout/components/measured-block"
import MinimumBar from "@modules/layout/components/minimum-bar"
import RouteProgress from "@modules/layout/components/route-progress"
import Search from "@modules/layout/components/search"
import SideMenu from "@modules/layout/components/side-menu"
import { LEGAL_PAGES } from "@modules/layout/templates/footer"
import { Suspense } from "react"

/**
 * Header in the original layout (docs/previous-app-ux.md, DECISIONS.md "Original layout"): the round RF logo at the
 * left, the hamburger with "Shop" in the centre (it opens the Shop menu: categories with their tier links, Sale, Deals
 * while one is live, Brands), and search, the bag and the account at the right. Over the home hero it is transparent
 * with white ink (globals.css, "Header over the home hero"); everywhere else it is the page colour. The delivery
 * address sits in a slim strip under the bar and scrolls away with the page; the bar is the sticky part.
 *
 * Phones (below 768px, docs/ux-design/app-shell.md section 1): one solid bar with the RF mark, the address label chip
 * and the Shop menu (icon only: it keeps the theme choice, Deals, Brands and Help). Cart, account and search live in
 * the bottom tab bar, so their header buttons are hidden here; the delivery strip is hidden because its chip is in
 * the bar. Desktop and tablet are unchanged.
 */
export default async function Nav() {
  const [{ categories }, deals] = await Promise.all([
    getCatalogMeta().catch(() => ({ categories: [] })),
    // Live mix-and-match deals (cached a minute); the Deals link only exists while there is one.
    listDeals(),
  ])
  const topLevel = orderCategories(categories.filter((c) => !c.parentId))
  const hasDeals = deals.length > 0

  const quickLinks = [
    { label: "Sale", href: "/store?view=sale" },
    ...(hasDeals ? [{ label: "Deals", href: "/deals" }] : []),
    ...topLevel.map((c) => ({
      label: c.name,
      href: `/categories/${c.handle}`,
    })),
    { label: "Find a brand", href: "/brands" },
  ]

  return (
    <>
      <Suspense fallback={null}>
        <RouteProgress />
      </Suspense>
      <div aria-hidden className="rf-header-space" />
      <MeasuredBlock
        name="--rf-header-measured"
        className="rf-site-header top-0 z-header bg-canvas"
        data-testid="site-header"
        style={{ viewTransitionName: "rf-header" }}
      >
        <MinimumBar />
        <header className="rf-header-bar">
          <div className="rf-header-inner mx-auto grid max-w-content grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-4 sm:px-6 small:grid-cols-[1fr_auto_1fr] small:gap-0">
            <div className="flex min-h-header items-center justify-start">
              <Suspense fallback={null}>
                <HeaderLead>
                  <Logo link={LocalizedClientLink} data-testid="nav-store-link" />
                </HeaderLead>
              </Suspense>
            </div>

            <div className="order-3 flex min-h-header items-center justify-center small:order-none">
              <Suspense fallback={null}>
                <SideMenu
                  hasDeals={hasDeals}
                  categories={topLevel.map((c) => ({
                    handle: c.handle,
                    name: c.name,
                    tiers: c.tiers,
                  }))}
                  info={[
                    { slug: "help", label: "Help and FAQ", href: "/help" },
                    { slug: "about", label: "About", href: "/about" },
                    ...LEGAL_PAGES,
                  ]}
                />
              </Suspense>
            </div>

            <div className="order-2 flex min-h-header min-w-0 items-center justify-end small:order-none">
              <Suspense fallback={null}>
                <DeliveryPill panel={false} className="rf-phone-address min-h-11 !px-2 small:hidden" />
              </Suspense>
              <Suspense fallback={null}>
                <Search quickLinks={quickLinks} className="hidden small:flex" />
              </Suspense>
              <div className="hidden small:contents">
                <BagButton />
                <AccountButton />
              </div>
            </div>
          </div>
        </header>
      </MeasuredBlock>
      <div className="rf-delivery-strip" data-testid="delivery-strip">
        <div className="mx-auto flex min-h-11 max-w-content items-center justify-center px-4 sm:px-6">
          <Suspense fallback={null}>
            <DeliveryPill className="min-h-11 !px-3" />
          </Suspense>
        </div>
      </div>
    </>
  )
}
