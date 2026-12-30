import type { HttpTypes } from "@medusajs/types"
import { Fragment, type ReactNode } from "react"
import ActionButton from "@modules/design/components/action-button"
import GuestOrdersNote from "../guest-orders-note"
import { dashboardOrders, defaultDashboardBlocks, greeting, type DashboardBlock } from "./dashboard"
import { Receipt } from "../order-card"

type OverviewProps = {
  customer: HttpTypes.StoreCustomer | null
  navigation: ReactNode
  children: ReactNode
}

export default function Overview({ customer, navigation, children }: OverviewProps) {
  return (
    <div className="rf-account-overview" data-testid="overview-page-wrapper">
      <header className="rf-account-masthead" data-rf-accent="section">
        <div>
          <p className="rf-account-label">My account</p>
          <h1 data-testid="welcome-message" data-value={customer?.first_name}>{greeting(customer?.first_name)}</h1>
        </div>
        <p className="text-note text-fg-muted" data-testid="customer-email" data-value={customer?.email}>
          {customer?.email}
        </p>
      </header>
      <div className="rf-account-overview-body grid min-w-0 gap-6">{children}</div>
      {navigation}
    </div>
  )
}

type HistoryProps = {
  history: ReturnType<typeof dashboardOrders>
  buyAgain?: ReactNode
  tracking?: ReactNode
  credit?: ReactNode
  refer?: ReactNode
  suggestions?: ReactNode
  viewed?: ReactNode
  blocks?: readonly DashboardBlock[]
}

export function History({
  history, buyAgain, tracking, credit, refer, suggestions, viewed, blocks = defaultDashboardBlocks,
}: HistoryProps) {
  const empty = history && !history.hero && !history.recent.length
  const content: Record<DashboardBlock, ReactNode> = {
    current: (
      <>
        {!history && (
          <div className="rf-account-notice" role="alert">
            <h2 className="text-section-title text-danger">Orders didn’t load</h2>
            <ActionButton href="/account/orders">Check orders</ActionButton>
          </div>
        )}
        {empty && (
          <section className="rf-account-welcome" data-rf-accent="empty">
            <h2>Find your first pick</h2>
            <span data-testid="no-orders-message" className="sr-only">No recent orders on this account</span>
            <p>Explore the menu at your own pace. Your first order will appear here.</p>
            <ActionButton href="/store">Browse the menu</ActionButton>
          </section>
        )}
        {history?.hero && <Receipt order={history.hero} hero tracking={tracking} />}
      </>
    ),
    buyAgain,
    recent: history && history.recent.length > 0 && (
      <section aria-labelledby="recent-orders-heading">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3">
          <h2 id="recent-orders-heading" className="text-section-title">Recent orders</h2>
          <ActionButton variant="ghost" href="/account/orders">All orders</ActionButton>
        </div>
        <ul className="grid gap-3">
          {history.recent.map((order) => <li key={order.id}><Receipt order={order} /></li>)}
        </ul>
      </section>
    ),
    guestNote: empty && <GuestOrdersNote />,
    credit,
    refer,
    suggestions,
    viewed,
  }
  return (
    <div className="rf-account-history" data-testid="orders-wrapper">
      {Array.from(new Set(blocks), (key) => <Fragment key={key}>{content[key]}</Fragment>)}
    </div>
  )
}
