import { listCartOptions, readCartOrMissing } from "@lib/data/cart"
import { retrieveCustomer } from "@lib/data/customer"
import { paidOnMainStore } from "@lib/data/main-store"
import CartTemplate from "@modules/cart/templates"
import { Metadata } from "next"
import { redirect } from "next/navigation"
import ClarityMask from "@modules/tracking/clarity-mask"
import RecoveryNotice from "@modules/email/recovery-notice"

export const metadata: Metadata = {
  title: "Cart",
  description: "View your cart",
  robots: { index: false, follow: false },
}

export default async function Cart({
  params,
  searchParams,
}: {
  params: Promise<{ countryCode: string }>
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const recovery = (await searchParams)?.recovery
  // A cart that could not be read is never shown as "Your cart is empty".
  const [read, paid] = await Promise.all([
    readCartOrMissing().then(
      (cart) => ({ ok: true as const, cart }),
      () => ({ ok: false as const, cart: null })
    ),
    paidOnMainStore(),
  ])
  // Paid at Main Store, and the shopper did not come back to the page that says so. It also sorts out what was added since.
  if (paid) redirect(`/${(await params).countryCode}/checkout/return`)
  if (!read.ok) {
    return (
      <ClarityMask>
        <div className="rf-cart-page py-8 desktop:py-12">
          <div className="content-container" data-testid="cart-container">
            <div role="alert" className="flex flex-col items-start gap-4" data-testid="cart-load-error">
              <h1 className="font-display text-3xl font-bold">We could not load your cart</h1>
              <p className="text-prose">Your items are still saved. Refresh the page to try again.</p>
            </div>
          </div>
        </div>
      </ClarityMask>
    )
  }
  const cart = read.cart
  // An order by now, whose answer this browser never got. The checkout page leads to it.
  if (cart?.completed_at) redirect(`/${(await params).countryCode}/checkout`)

  const customer = await retrieveCustomer()
  // Read for the shipping progress line only; unreadable options just hide the line.
  const shippingOptions = cart?.items?.length ? await listCartOptions().then((r) => r.shipping_options).catch(() => []) : []

  return (
    <ClarityMask>
      <RecoveryNotice reason={Array.isArray(recovery) ? recovery[0] : recovery} />
      <CartTemplate cart={cart} customer={customer} shippingOptions={shippingOptions} />
    </ClarityMask>
  )
}
