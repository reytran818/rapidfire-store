import { readOwnCart } from "@lib/data/own-cart"
import { cartTrackItems } from "@lib/tracking/cart-items"
import LastGood from "@modules/checkout/components/last-good"
import OrderedAlready from "@modules/checkout/components/ordered-already"
import CheckoutForm from "@modules/checkout/templates/checkout-form"
import { TrackCheckout } from "@modules/tracking/commerce-trackers"
import { Metadata } from "next"
import { redirect } from "next/navigation"

export const metadata: Metadata = {
  title: "Checkout",
  robots: { index: false, follow: false },
}

type Props = {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function Checkout({ params, searchParams }: Props) {
  // A cart that could not be read is not "missing": say so instead of answering Page not found.
  const read = await readOwnCart().then(
    (cart) => ({ ok: true as const, cart }),
    () => ({ ok: false as const, cart: null })
  )
  if (!read.ok) {
    return (
      <LastGood failed>
        <div className="rf-checkout-page content-container py-8 desktop:py-12">
          <div role="alert" className="flex flex-col items-start gap-4" data-testid="checkout-load-error">
            <h1 className="rf-checkout-heading font-display text-3xl font-semibold tracking-tight small:text-4xl">
              We could not load your cart
            </h1>
            <p className="text-prose">Your items are still saved. Refresh the page to try again.</p>
          </div>
        </div>
      </LastGood>
    )
  }
  const cart = read.cart
  const { countryCode } = await params

  if (cart?.completed_at) {
    return (
      <LastGood>
        <div className="rf-checkout-page content-container py-8 desktop:py-12">
          <OrderedAlready cartId={cart.id} />
        </div>
      </LastGood>
    )
  }

  // No cart, or nothing in it (an order was just placed, or another tab emptied it): the cart page says so and offers the menu.
  if (!cart?.items?.length) redirect(`/${countryCode}/cart`)

  const { step, pm } = await searchParams

  return (
    <LastGood>
      <div className="rf-checkout-page content-container grid gap-4 py-8 desktop:gap-x-8 desktop:py-12">
        <h1 className="rf-checkout-heading font-display text-3xl font-semibold tracking-tight small:text-4xl">
          Checkout
        </h1>
        <TrackCheckout cartId={cart.id} items={cartTrackItems(cart)} value={Number(cart.total ?? 0)} currency={cart.currency_code} />
        <CheckoutForm cart={cart} countryCode={countryCode} step={[step].flat()[0]} pm={[pm].flat()[0]} />
      </div>
    </LastGood>
  )
}
