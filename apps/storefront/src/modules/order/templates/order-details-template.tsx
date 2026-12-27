"use client"

import type { OrderDeliveryData } from "@lib/data/delivery"
import { ArrowLeftIcon } from "@modules/design/components/icons/arrow-left-icon"
import Panel from "@modules/design/components/panel"
import { HttpTypes } from "@medusajs/types"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import Help from "@modules/order/components/help"
import Items from "@modules/order/components/items"
import DeliveryStatus from "@modules/order/components/delivery-status"
import OrderDetails, { OrderReference } from "@modules/order/components/order-details"
import OrderSummary from "@modules/order/components/order-summary"
import PaymentDetails from "@modules/order/components/payment-details"
import ShippingDetails from "@modules/order/components/shipping-details"
import TrackingDetails, { type TrackingEntry } from "@modules/order/components/tracking-details"
import { CashAppOrderPayment } from "@modules/checkout/components/cashapp-payment"
import { hasCashAppPayment } from "@modules/checkout/components/cashapp-payment/utils"
import React from "react"

type OrderDetailsTemplateProps = {
  order: HttpTypes.StoreOrder
  hasContact: boolean
  tracking?: TrackingEntry[]
  delivery?: OrderDeliveryData | null
}

const OrderDetailsTemplate: React.FC<OrderDetailsTemplateProps> = ({
  order,
  tracking,
  hasContact,
  delivery,
}) => {
  return (
    <div className="original-order grid gap-6">
      <LocalizedClientLink
        href="/account/orders"
        className="inline-flex min-h-11 w-fit items-center gap-2 text-body text-fg-muted hover:text-fg"
        data-testid="back-to-overview-button"
      >
        <ArrowLeftIcon size={20} /> Orders
      </LocalizedClientLink>
      <header className="rf-order-masthead rf-editorial-masthead" data-rf-accent="receipt">
        <div className="rf-order-masthead-inner px-4 small:px-6">
          <h1 className="text-display">Order details</h1>
          <OrderReference displayId={order.display_id} />
        </div>
      </header>
      <div className="rf-order-layout" data-testid="order-details-container">
        <div className="grid min-w-0 content-start gap-6">
          {hasCashAppPayment(order) && <CashAppOrderPayment orderId={order.id} hasContact={hasContact} />}
          <Panel className="grid min-w-0 gap-4 p-4 small:p-6">
            <DeliveryStatus orderId={order.id} initialData={delivery} />
            <OrderDetails order={order} showStatus />
          </Panel>
        </div>
        <section className="original-order-sheet rf-order-receipt grid min-w-0 gap-4" aria-label="Order summary">
          <Items order={order} />
          <OrderSummary order={order} />
        </section>
        <Panel className="grid min-w-0 gap-4 p-4 small:p-6">
          <ShippingDetails order={order} />
          <TrackingDetails tracking={tracking} />
          <PaymentDetails order={order} />
          <Help />
        </Panel>
      </div>
    </div>
  )
}

export default OrderDetailsTemplate
