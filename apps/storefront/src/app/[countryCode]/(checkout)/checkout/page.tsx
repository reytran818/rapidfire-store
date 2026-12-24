import { readCartOrMissing } from "@lib/data/cart"
import { retrieveCustomer } from "@lib/data/customer"
import PaymentWrapper from "@modules/checkout/components/payment-wrapper"
import CheckoutForm from "@modules/checkout/templates/checkout-form"
import CheckoutSummary, { CheckoutTotals } from "@modules/checkout/templates/checkout-summary"
import { TrackCheckout, TrackCheckoutProgress } from "@modules/tracking/commerce-trackers"
import { Metadata } from "next"
import { redirect } from "next/navigation"

export const metadata: Metadata = {
  title: "Checkout",
  robots: { index: false, follow: false },
}

export default async function Checkout({ params }: { params: Promise<{ countryCode: string }> }) {
  // A cart that could not be read is not "missing": say so instead of answering Page not found.
  const read = await readCartOrMissing().then(
    (cart) => ({ ok: true as const, cart }),
    () => ({ ok: false as const, cart: null })
  )
  if (!read.ok) {
    return (
      <div className="rf-checkout-page content-container py-8 desktop:py-12">
        <div role="alert" className="flex flex-col items-start gap-4" data-testid="checkout-load-error">
          <h1 className="rf-checkout-heading font-display text-3xl font-semibold tracking-tight small:text-4xl">
            We could not load your cart
          </h1>
          <p className="text-prose">Your items are still saved. Refresh the page to try again.</p>
        </div>
      </div>
    )
  }
  const cart = read.cart

  if (!cart) {
    // No cart (an order was just placed, or nothing was added yet): the cart page says so and offers the menu.
    const { countryCode } = await params
    redirect(`/${countryCode}/cart`)
  }

  const customer = await retrieveCustomer()

  return (
    <div className="rf-checkout-page content-container grid gap-4 py-8 desktop:gap-x-8 desktop:py-12">
      <h1 className="rf-checkout-heading font-display text-3xl font-semibold tracking-tight small:text-4xl">
        Checkout
      </h1>
      <TrackCheckout
        cartId={cart.id}
        items={(cart.items ?? []).map((l) => ({
          productId: l.product_id,
          variantId: l.variant_id,
          title: l.product_title ?? l.title,
          price: l.unit_price,
          quantity: l.quantity,
        }))}
        value={Number(cart.total ?? 0)}
        currency={cart.currency_code}
      />
      <TrackCheckoutProgress
        cart={cart}
        shippingOption={cart.shipping_methods?.at(-1)?.shipping_option_id ?? null}
        paymentProvider={cart.payment_collection?.payment_sessions?.find((s) => s.status === "pending")?.provider_id ?? null}
      />
      <CheckoutTotals cart={cart} />
      <div className="rf-checkout-task min-w-0">
        <PaymentWrapper cart={cart}>
          <CheckoutForm cart={cart} customer={customer} />
        </PaymentWrapper>
      </div>
      <CheckoutSummary cart={cart} />
    </div>
  )
}
