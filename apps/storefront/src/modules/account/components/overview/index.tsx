import { formatOrderDate } from "@lib/util/order-date"
import ActionButton from "@modules/design/components/action-button"
import Panel from "@modules/design/components/panel"
import SectionHeading from "@modules/design/components/section-heading"
import Sticker from "@modules/common/icons/sticker"
import type { ReactNode } from "react"

import { convertToLocale } from "@lib/util/money"
import { Loyalty } from "@lib/data/loyalty"
import { HttpTypes } from "@medusajs/types"
import RewardsPanel from "@modules/account/components/rewards-panel"
import GuestOrdersNote from "@modules/account/components/guest-orders-note"
import ReorderButton from "@modules/personal/reorder-button"

type OverviewProps = {
  customer: HttpTypes.StoreCustomer | null
  orders: HttpTypes.StoreOrder[] | null
  loyalty?: Loyalty | null
  navigation?: ReactNode
}

const Overview = ({ customer, orders, loyalty = null, navigation }: OverviewProps) => {
  const profileCompletion = getProfileCompletion(customer)
  const addressCount = customer?.addresses?.length || 0

  return (
    <div className="rf-account-overview" data-testid="overview-page-wrapper">
      <header className="rf-account-masthead rf-editorial-masthead" data-rf-accent="section">
        <h1 className="text-display" data-testid="welcome-message" data-value={customer?.first_name}>
          Hello {customer?.first_name}
        </h1>
        <p className="text-note">
          Signed in as:{" "}
          <strong data-testid="customer-email" data-value={customer?.email}>{customer?.email}</strong>
        </p>
      </header>
      {navigation}
      <div className="rf-account-overview-body grid min-w-0 gap-6">
        <section aria-labelledby="recent-orders-heading" className="grid gap-4">
          <SectionHeading
            id="recent-orders-heading"
            title="Recent orders" leading={<Sticker shape="receipt" size={18} className="shrink-0" />}
          />
          <ul className="grid gap-4" data-testid="orders-wrapper">
            {orders?.slice(0, 5).map((order, index) => (
              <Panel as="li" className="grid min-w-0 gap-4 border-t border-t-hairline-strong p-4 small:p-6"
                key={order.id} data-testid="order-wrapper" data-value={order.id}>
                <SectionHeading
                  as="h3"
                  title={<>Order <span data-testid="order-id" data-value={order.display_id}>#{order.display_id}</span></>}
                />
                <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 text-note">
                  <div>
                    <dt className="text-fg-muted">Order date</dt>
                    <dd data-testid="order-created-date">{formatOrderDate(order.created_at)}</dd>
                  </div>
                  <div className="text-right">
                    <dt className="text-fg-muted">Total</dt>
                    <dd data-testid="order-amount" className="font-semibold">
                      {convertToLocale({ amount: order.total, currency_code: order.currency_code })}
                    </dd>
                  </div>
                </dl>
                <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-4">
                  <ActionButton href={`/account/orders/details/${order.id}`} variant={index === 0 ? "primary" : "outline"} data-testid="open-order-button">
                    View order
                  </ActionButton>
                  <ReorderButton orderId={order.id} displayId={order.display_id} placedAt={order.created_at} variant="outline" />
                </div>
              </Panel>
            ))}
            {orders === null && (
              <Panel as="li" className="p-4 small:p-6">
                <p role="alert" className="text-danger">
                  Orders didn’t load. Refresh this page.
                </p>
              </Panel>
            )}
            {orders?.length === 0 && (
              <Panel as="li" className="grid justify-items-start gap-3 p-4 small:p-6" data-rf-accent="empty">
                <SectionHeading as="h3" title={<span data-testid="no-orders-message">No recent orders on this account</span>} />
                <GuestOrdersNote />
                <ActionButton href="/store">Browse the menu</ActionButton>
              </Panel>
            )}
          </ul>
        </section>
        <Panel className="p-4 small:p-6">
          <dl className="grid grid-cols-2 gap-4 text-note">
            <div>
              <dt className="font-semibold">Profile</dt>
              <dd className="text-fg-muted">
                <span data-testid="customer-profile-completion" data-value={profileCompletion}>{profileCompletion}%</span>{" "}
                completed
              </dd>
            </div>
            <div>
              <dt className="font-semibold">Addresses</dt>
              <dd className="text-fg-muted">
                <span data-testid="addresses-count" data-value={addressCount}>{addressCount}</span>{" "}
                saved
              </dd>
            </div>
          </dl>
        </Panel>
        <RewardsPanel loyalty={loyalty} />
      </div>
    </div>
  )
}

const getProfileCompletion = (customer: HttpTypes.StoreCustomer | null) => {
  let count = 0

  if (!customer) {
    return 0
  }

  if (customer.email) {
    count++
  }

  if (customer.first_name && customer.last_name) {
    count++
  }

  if (customer.phone) {
    count++
  }

  const billingAddress = customer.addresses?.find(
    (addr) => addr.is_default_billing
  )

  if (billingAddress) {
    count++
  }

  return (count / 4) * 100
}

export default Overview
