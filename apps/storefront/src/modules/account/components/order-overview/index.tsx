"use client"

import ActionButton from "@modules/design/components/action-button"

import Sticker from "@modules/common/icons/sticker"
import Panel from "@modules/design/components/panel"
import SectionHeading from "@modules/design/components/section-heading"

import OrderCard from "../order-card"
import GuestOrdersNote from "../guest-orders-note"
import { HttpTypes } from "@medusajs/types"

const OrderOverview = ({ orders }: { orders: HttpTypes.StoreOrder[] }) => {
  if (orders?.length) {
    return (
      <div className="grid gap-4">
        {orders.map((o, index) => (
          <OrderCard key={o.id} order={o} primary={index === 0} />
        ))}
      </div>
    )
  }

  return (
    <Panel className="grid justify-items-start gap-3 p-4 small:p-6" data-testid="no-orders-container" data-rf-accent="empty">
      <SectionHeading title="No orders on this account yet" leading={<Sticker shape="receipt" size={18} className="shrink-0" />} />
      <GuestOrdersNote onOrdersPage />
      <ActionButton href="/" data-testid="continue-shopping-button">
        Shop now
      </ActionButton>
    </Panel>
  )
}

export default OrderOverview
