"use client"

import { Heading } from "@modules/common/components/ui"

import CartTotals from "@modules/common/components/cart-totals"
import Divider from "@modules/common/components/divider"
import DiscountCode from "@modules/checkout/components/discount-code"
import StoreCreditControl from "@modules/checkout/components/store-credit"
import ActionButton from "@modules/design/components/action-button"
import Sticker from "@modules/common/icons/sticker"
import { HttpTypes } from "@medusajs/types"

type SummaryProps = {
  cart: HttpTypes.StoreCart
}

const Summary = ({ cart }: SummaryProps) => {
  return (
    <div data-rf-accent="receipt" className="flex min-w-0 flex-col gap-4">
      <Heading level="h2" className="rf-summary-title flex items-center gap-2">
        <Sticker shape="receipt" size={18} />
        Your order
      </Heading>
      <DiscountCode cart={cart} />
      <StoreCreditControl cart={cart} />
      <Divider />
      <CartTotals totals={cart} />
      <div className="rf-cart-checkout-dock">
        <ActionButton
          href="/checkout"
          size="lg"
          fullWidth
          data-testid="checkout-button"
        >
          Checkout
        </ActionButton>
      </div>
    </div>
  )
}

export default Summary
