import PaymentReturn from "@modules/checkout/components/payment-return"
import { Metadata } from "next"

export const metadata: Metadata = {
  title: "Order status",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
}

/** Where Main Store sends a shopper back to. The address proves nothing, so nothing in it is read. */
export default async function PaymentReturnPage({ params }: { params: Promise<{ countryCode: string }> }) {
  const { countryCode } = await params
  return (
    <div className="rf-checkout-page content-container py-8 desktop:py-12">
      <h1 className="rf-checkout-heading font-display text-3xl font-semibold tracking-tight small:text-4xl">Order status</h1>
      <PaymentReturn countryCode={countryCode} />
    </div>
  )
}
