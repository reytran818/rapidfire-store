import { Heading } from "@modules/common/components/ui"

import ItemsPreviewTemplate from "@modules/cart/templates/preview"
import DiscountCode from "@modules/checkout/components/discount-code"
import StoreCreditControl from "@modules/checkout/components/store-credit"
import CartTotals from "@modules/common/components/cart-totals"
import Sticker from "@modules/common/icons/sticker"
import { HttpTypes } from "@medusajs/types"
import { getAffiliateConfig } from "@lib/data/affiliate"
import ReferralCodeField from "@modules/affiliate/referral-code-field"

export function CheckoutTotals({ cart }: { cart: HttpTypes.StoreCart }) {
  return (
    <section
      aria-labelledby="checkout-totals-title"
      className="rf-checkout-totals rf-cart-summary rf-cart-summary--compact grid gap-2"
      data-rf-accent="receipt"
    >
      <Heading level="h2" id="checkout-totals-title" className="rf-summary-title flex items-center justify-between gap-2">
        Summary
        <Sticker shape="receipt" size={18} />
      </Heading>
      <CartTotals totals={cart} />
    </section>
  )
}

const CheckoutSummary = async ({ cart }: { cart: HttpTypes.StoreCart }) => {
  const affiliate = await getAffiliateConfig()
  return (
    <section aria-labelledby="checkout-items-title" className="rf-checkout-summary rf-cart-summary grid gap-4">
      <Heading level="h2" id="checkout-items-title" className="rf-summary-title">
        In your cart
      </Heading>
      <ItemsPreviewTemplate cart={cart} />
      <div className="grid gap-3">
        <DiscountCode cart={cart} />
        {affiliate?.allow_checkout_code ? <ReferralCodeField /> : null}
        <StoreCreditControl cart={cart} />
      </div>
    </section>
  )
}

export default CheckoutSummary
