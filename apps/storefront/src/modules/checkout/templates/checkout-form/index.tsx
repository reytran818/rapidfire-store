import { isSelectablePaymentProvider, paymentInfoMap } from "@lib/constants"
import { parseContact } from "@lib/content/contact"
import { getAffiliateConfig } from "@lib/data/affiliate"
import { retrieveCustomer } from "@lib/data/customer"
import { getPricingRules, type PricingRules } from "@lib/data/deals"
import { getDeliveryWindows } from "@lib/data/delivery"
import { calculatePriceForShippingOption, listCartShippingMethods } from "@lib/data/fulfillment"
import { handOverState, mainStoreJoined } from "@lib/data/main-store"
import { listCartPaymentMethods } from "@lib/data/payment"
import { cartTrackItems } from "@lib/tracking/cart-items"
import { savableFields } from "@lib/util/checkout-fields"
import {
  cartGoods,
  checkoutDetails,
  checkoutTotals,
  deliveryChoices,
  heldFields,
  paymentMethodFor,
  paymentMethodIds,
  type PaymentChoice,
} from "@lib/util/checkout-view"
import { isCashAppProvider, isCrypto, isOctoPayProvider, isOrderedFirst } from "@lib/util/payment-provider"
import type { HttpTypes } from "@medusajs/types"
import ReferralCodeField from "@modules/affiliate/referral-code-field"
import CheckoutRetry from "@modules/checkout/components/checkout-retry"
import DiscountCode from "@modules/checkout/components/discount-code"
import LastGood from "@modules/checkout/components/last-good"
import CheckoutScreen from "@modules/checkout/components/one-screen"
import Summary from "@modules/checkout/components/one-screen/summary"
import OrderItems from "@modules/checkout/components/order-items"
import PaymentStep from "@modules/checkout/components/payment-step"
import StoreCreditControl from "@modules/checkout/components/store-credit"
import Terms from "@modules/checkout/components/terms"
import LocalizedClientLink from "@modules/common/components/localized-client-link/outer"
import { redirect } from "next/navigation"

/** What the screen says about a method. The backend sets every price; a rule that is on is only named here. */
function describe(id: string, rules: PricingRules): PaymentChoice {
  const { title: name = id, icon: mark = null } = paymentInfoMap[id] ?? {}
  const choice: PaymentChoice = { id, name, mark, note: null, line: null }
  if (isOctoPayProvider(id)) return { ...choice, note: "Pay on Main Store, then return here to check your order." }
  const { cashapp_fee_percent: fee, crypto_discount_percent: discount } = rules
  if (isCashAppProvider(id)) {
    const note = "Place your order first. The next page shows how much to send in Cash App. Our team checks payments by hand. We ship once your payment is confirmed."
    return fee
      ? { ...choice, name: `${name} (+${fee}% fee)`, note: `A ${fee}% Cash App processing fee is added to your total. ${note}`, line: "payment_method_fee" }
      : { ...choice, note }
  }
  if (isCrypto(id)) {
    const note = "The payment address and the amount appear on the next page."
    return discount
      ? { ...choice, name: `${name} (${discount}% off)`, note: `${discount}% off your items when you pay with crypto. ${note}`, line: "payment_method_discount" }
      : { ...choice, note }
  }
  return choice
}

type Session = HttpTypes.StorePaymentSession
const isOpen = ({ status }: Session) => status === "pending" || status === "authorized"

/**
 * Whether the backend locks the cart for this crypto payment (its `cartIsLocked`): a transfer was seen or verified, or one was named
 * that can still count. One that nobody has seen counts no more once its time is over.
 */
const coinsSent = ({ status, data }: Session) =>
  status === "authorized" || !!data?.verification || !!data?.tx || (!!data?.pending_tx && !(Date.now() > Date.parse(String(data.not_after))))

/**
 * The payment that waits for its own step: a crypto transfer or a card that is paid here, before there is an order. Undefined for
 * everything else, so the shopper gets the form.
 *
 * `sent`: coins are on their way. Only this step can finish such an order, whatever the address of the page says and whether or not
 * the store still offers crypto.
 */
function waitingPayment(cart: HttpTypes.StoreCart, offered: string[] | null, step?: string, pm?: string): { id: string; sent: boolean } | undefined {
  const sessions = cart.payment_collection?.payment_sessions?.filter(isOpen) ?? []
  const sent = sessions.find((one) => isCrypto(one.provider_id) && coinsSent(one))
  if (sent) return { id: sent.provider_id, sent: true }
  const id = pm === "pp_octopay_native" ? pm : sessions.find(({ status }) => status === "pending")?.provider_id
  // A null list means the cart is not ready. Filtering new choices must not hide an existing crypto session.
  if (step !== "review" || !id || !offered || isOrderedFirst(id)) return
  return isCrypto(id) || offered.includes(id) ? { id, sent: false } : undefined
}

export default async function CheckoutForm({ cart, countryCode, step, pm }: {
  cart: HttpTypes.StoreCart
  countryCode: string
  step?: string
  pm?: string
}) {
  const [customer, options, methods, rules, windows, affiliate, joined] = await Promise.all([
    retrieveCustomer(),
    listCartShippingMethods(cart.id),
    listCartPaymentMethods(cart.region?.id ?? ""),
    getPricingRules(),
    getDeliveryWindows(cart.id),
    getAffiliateConfig(),
    mainStoreJoined(cart.id),
  ])
  // Paid on the main store, and the shopper did not come back through the return page: this cart must not be paid twice. That it could
  // not go there now does not say that it never went. A cart without an email never did, and the plugin refuses to speak about it.
  if (cart.email && joined !== null && (await handOverState(cart.id)) === "paid") redirect(`/${countryCode}/checkout/return`)

  // null is a failed read (an empty list is an answer). Say so: a blank column leaves the shopper stuck.
  // The text says nothing about payment or order state, which this failure does not tell us.
  if (!options || !methods) {
    return (
      <LastGood failed>
        <div role="alert" className="flex w-full min-w-0 flex-col items-start gap-4" data-testid="checkout-options-error">
          <h2 className="font-display text-2xl font-semibold tracking-tight text-danger">Checkout didn’t load</h2>
          <CheckoutRetry />
        </div>
      </LastGood>
    )
  }

  const calculated = await Promise.all(
    options.filter((option) => option.price_type === "calculated").map(async ({ id }) => [id, (await calculatePriceForShippingOption(id, cart.id))?.amount ?? null] as const)
  )
  const payments = paymentMethodIds(methods.map(({ id }) => id).filter(isSelectablePaymentProvider), joined).map((id) => describe(id, rules))
  const totals = checkoutTotals(cart)
  const { credit_line_total } = cart as { credit_line_total?: number }
  const held = savableFields(heldFields(cart))
  const count = (cart.items ?? []).reduce((sum, item) => sum + item.quantity, 0)
  const goods = <OrderItems cart={cart} />
  const items = (
    <>
      {goods}
      <LocalizedClientLink href="/cart" className="inline-flex min-h-11 items-center text-body underline underline-offset-4" data-testid="checkout-edit-cart">
        Edit cart
      </LocalizedClientLink>
    </>
  )

  const ready = held.email && held.shipping_option_id && held.attested && totals.total > 0
  const waiting = waitingPayment(cart, ready ? payments.map(({ id }) => id) : null, step, pm)
  if (waiting) {
    // Only the payment that is shown: another one can hold what is meant for the page of its order.
    const sessions = cart.payment_collection?.payment_sessions?.filter((one) => one.provider_id === waiting.id && isOpen(one))
    return (
      <LastGood>
        <Summary totals={totals} count={count}>
          {/* With coins on their way the backend refuses every change of the cart. */}
          {waiting.sent ? goods : items}
        </Summary>
        <section aria-labelledby="checkout-payment-title" className="rf-checkout-task rf-checkout-step grid min-w-0 gap-4">
          <h2 id="checkout-payment-title" tabIndex={-1} className="rf-step-title">
            Payment
          </h2>
          <PaymentStep
            cart={{ ...cart, payment_collection: { ...cart.payment_collection!, payment_sessions: sessions } }}
            hasContact={parseContact().channels.length > 0}
          />
          <Terms verb="Place order" />
          {waiting.sent ? null : (
            <LocalizedClientLink href="/checkout?step=payment" className="inline-flex min-h-11 items-center text-body underline underline-offset-4" data-testid="checkout-back-link">
              Edit checkout
            </LocalizedClientLink>
          )}
        </section>
      </LastGood>
    )
  }

  return (
    <LastGood>
      <CheckoutScreen
        cartId={cart.id}
        owner={customer?.id ?? ""}
        step={step}
        details={checkoutDetails(cart, customer)}
        held={held}
        goods={cartGoods(cart)}
        totals={totals}
        deliveries={deliveryChoices(options, Object.fromEntries(calculated))}
        windows={windows}
        payments={payments}
        partial={joined === undefined}
        payWith={paymentMethodFor(payments.map(({ id }) => id), cart)}
        tracked={cartTrackItems(cart)}
        count={count}
        items={items}
        codes={
          <>
            <DiscountCode cart={{ id: cart.id, promotions: cart.promotions, currency_code: cart.currency_code }} />
            {affiliate?.allow_checkout_code ? <ReferralCodeField /> : null}
            {/* Asking for the credit is one more save, so a store without rewards does not ask. */}
            {rules.store_credit || totals.credit_lines.some((line) => line.reference === "store-credit") ? (
              <StoreCreditControl cart={{ id: cart.id, total: cart.total, item_subtotal: cart.item_subtotal, credit_line_total, customer_id: cart.customer_id }} />
            ) : null}
          </>
        }
      />
    </LastGood>
  )
}
