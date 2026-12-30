import { getContact } from "@lib/data/shop-info"
import { getOrderDelivery } from "@lib/data/delivery"
import { cookies as nextCookies } from "next/headers"

import CartTotals from "@modules/common/components/cart-totals"
import Panel from "@modules/design/components/panel"
import ClearBagSnapshot from "@modules/order/components/clear-bag-snapshot"
import { TrackPurchase } from "@modules/tracking/commerce-trackers"
import Help from "@modules/order/components/help"
import Items from "@modules/order/components/items"
import OnboardingCta from "@modules/order/components/onboarding-cta"
import DeliveryStatus from "@modules/order/components/delivery-status"
import OrderDetails, { OrderReference } from "@modules/order/components/order-details"
import ShippingDetails from "@modules/order/components/shipping-details"
import TrackingDetails, { type TrackingEntry } from "@modules/order/components/tracking-details"
import PaymentDetails from "@modules/order/components/payment-details"
import { HttpTypes } from "@medusajs/types"
import { CashAppOrderPayment } from "@modules/checkout/components/cashapp-payment"
import { hasCashAppPayment } from "@modules/checkout/components/cashapp-payment/utils"
import { getCashAppOrder } from "@modules/checkout/components/cashapp-payment/api"
import type { CashAppOrderView } from "@modules/checkout/components/cashapp-payment/types"

// The Cash App instructions are read with the page so they show on first paint; a slow read never holds the page
// longer than this, and the block then loads (and retries) in the browser.
const CASHAPP_SERVER_READ_MS = 3_000
async function cashAppInitial(orderId: string): Promise<CashAppOrderView | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), CASHAPP_SERVER_READ_MS) })
  try {
    const result = await Promise.race([getCashAppOrder(orderId), late])
    return result?.ok && result.body ? result.body.cashapp : null
  } catch {
    return null
  } finally {
    if (timer !== undefined) clearTimeout(timer as Parameters<typeof clearTimeout>[0])
  }
}

type OrderCompletedTemplateProps = {
  order: HttpTypes.StoreOrder
  tracking?: TrackingEntry[]
}

export default async function OrderCompletedTemplate({
  order,
  tracking,
}: OrderCompletedTemplateProps) {
  const [cookies, delivery, cashapp] = await Promise.all([
    nextCookies(),
    getOrderDelivery(order.id).catch(() => null),
    hasCashAppPayment(order) ? cashAppInitial(order.id) : Promise.resolve(null),
  ])

  const isOnboarding = cookies.get("_medusa_onboarding")?.value === "true"

  return (
    <div className="original-order min-h-[calc(100vh-4rem)]">
      <ClearBagSnapshot />
      <TrackPurchase
        orderId={order.id}
        displayId={order.display_id}
        items={(order.items ?? []).map((l) => ({
          productId: l.product_id,
          variantId: l.variant_id,
          title: l.product_title ?? l.title,
          price: l.unit_price,
          quantity: l.quantity,
        }))}
        value={Number(order.total ?? 0)}
        currency={order.currency_code}
      />
      <div data-testid="order-complete-container">
        <header className="rf-order-masthead rf-editorial-masthead" data-rf-accent="receipt">
          <div className="content-container rf-order-masthead-inner">
            <div>
              <h1 className="text-display">Thanks, we’ve got your order.</h1>
              <p className="mt-3 text-prose">Save this number to look up your order.</p>
            </div>
            <OrderReference displayId={order.display_id} />
          </div>
        </header>
        <div className="content-container flex flex-col gap-6 py-8 desktop:py-12">
          <div className="rf-order-layout">
            <div className="grid min-w-0 content-start gap-6">
              {hasCashAppPayment(order) && (
                // Instructions, live status (polls while unpaid) and the "Report payment" form.
                <CashAppOrderPayment orderId={order.id} initial={cashapp} hasContact={(await getContact()).channels.length > 0} />
              )}
              <Panel className="grid min-w-0 gap-4 p-4 small:p-6">
                <DeliveryStatus orderId={order.id} initialData={delivery} />
                <OrderDetails order={order} />
              </Panel>
            </div>
            <section className="original-order-sheet rf-order-receipt grid min-w-0 gap-4" aria-labelledby="receipt-summary">
              <h2 id="receipt-summary">What you ordered</h2>
              <Items order={order} />
              <CartTotals totals={order} />
            </section>
            <Panel className="grid min-w-0 gap-4 p-4 small:p-6">
              <ShippingDetails order={order} />
              <TrackingDetails tracking={tracking} />
              <PaymentDetails order={order} />
              <Help />
            </Panel>
          </div>
          {isOnboarding && <OnboardingCta orderId={order.id} />}
        </div>
      </div>
    </div>
  )
}
