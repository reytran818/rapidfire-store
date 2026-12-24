import { isCartAgeVerifiedByCookie } from "@lib/data/cart"
import { getDeliveryWindows } from "@lib/data/delivery"
import DeliveryWindow from "@modules/checkout/components/delivery-window"
import { getPricingRules } from "@lib/data/deals"
import { listCartShippingMethods } from "@lib/data/fulfillment"
import { listCartPaymentMethods } from "@lib/data/payment"
import { isCartAgeVerified } from "@lib/util/age"
import { HttpTypes } from "@medusajs/types"
import AgeVerification from "@modules/checkout/components/age-verification"
import CheckoutRetry from "@modules/checkout/components/checkout-retry"
import Addresses from "@modules/checkout/components/addresses"
import Payment from "@modules/checkout/components/payment"
import Review from "@modules/checkout/components/review"
import Shipping from "@modules/checkout/components/shipping"

export default async function CheckoutForm({
  cart,
  customer,
}: {
  cart: HttpTypes.StoreCart | null
  customer: HttpTypes.StoreCustomer | null
}) {
  if (!cart) {
    return null
  }

  const shippingMethods = await listCartShippingMethods(cart.id)
  const paymentMethods = await listCartPaymentMethods(cart.region?.id ?? "")
  const pricingRules = await getPricingRules()
  const delivery = await getDeliveryWindows(cart.id)
  // A failed delivery read says nothing about the cart: money may already have
  // moved, so Payment and Review must stay reachable. The backend guards still
  // refuse completion without a recorded window.
  const deliveryReady =
    !delivery.enabled ||
    !!delivery.selected ||
    delivery.payment_recovery === true ||
    delivery.error === true

  // null is a failed read (an empty list is an answer). Say so: a blank column leaves the shopper stuck.
  // The text says nothing about payment or order state, which this failure does not tell us.
  if (!shippingMethods || !paymentMethods) {
    return (
      <div role="alert" className="flex w-full min-w-0 flex-col items-start gap-4" data-testid="checkout-options-error">
        <h2 className="font-display text-2xl font-semibold tracking-tight">We could not load checkout</h2>
        <p className="text-prose text-danger">Your items are still saved. Select Try again to reload this page.</p>
        <CheckoutRetry />
      </div>
    )
  }

  const ageVerified =
    isCartAgeVerified(cart) || (await isCartAgeVerifiedByCookie(cart.id))

  let stepNumber = 0

  return (
    <div className="rf-checkout-steps w-full min-w-0 grid grid-cols-1 gap-y-4">
      <Addresses stepNumber={++stepNumber} cart={cart} customer={customer} />

      {delivery.enabled && (
        <DeliveryWindow
          stepNumber={++stepNumber}
          cartId={cart.id}
          hasAddress={!!cart.shipping_address?.postal_code}
          availability={delivery}
        />
      )}

      <Shipping stepNumber={++stepNumber} cart={cart} availableShippingMethods={shippingMethods} />

      <AgeVerification stepNumber={++stepNumber} verified={ageVerified} />

      {deliveryReady && (
        <Payment
          stepNumber={++stepNumber}
          cart={cart}
          availablePaymentMethods={paymentMethods}
          ageVerified={ageVerified}
          pricingRules={pricingRules}
        />
      )}

      {deliveryReady && <Review stepNumber={++stepNumber} cart={cart} ageVerified={ageVerified} />}
    </div>
  )
}
