import { Metadata } from "next"

import LocalizedClientLink from "@modules/common/components/localized-client-link"
import OrderLookup from "@modules/order/components/order-lookup"

export const metadata: Metadata = {
  title: "Find your order",
  description: "See where your Rapid Fire order is.",
  robots: { index: false, follow: false },
}

/** /us/order/lookup: somebody who ordered without an account has no list of orders, only the confirmation email. */
export default function OrderLookupPage() {
  return (
    <div className="original-account flex-1" data-testid="order-lookup" data-clarity-mask="True">
      <div className="content-container flex justify-center py-8 desktop:py-12">
        <div className="original-auth-panel rf-auth-entry">
          <header className="rf-auth-intro rf-editorial-masthead" data-rf-accent="section">
            <h1>Find your order</h1>
            <p className="text-prose">Enter the order number from your confirmation email and the email address you ordered with.</p>
          </header>
          <div className="rf-auth-form">
            <OrderLookup />
            <p className="mt-4 border-t border-hairline pt-4 text-note text-fg-muted">
              Have an account?{" "}
              <LocalizedClientLink href="/account/orders" className="inline-flex min-h-11 items-center font-bold text-fg underline underline-offset-4">
                See all your orders
              </LocalizedClientLink>
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
