"use client"

import { Heading } from "@modules/common/components/ui"

import CartTotals from "@modules/common/components/cart-totals"
import Divider from "@modules/common/components/divider"
import DiscountCode from "@modules/checkout/components/discount-code"
import StoreCreditControl from "@modules/checkout/components/store-credit"
import ActionButton from "@modules/design/components/action-button"
import { useBag } from "@lib/context/bag-context"
import { convertToLocale } from "@lib/util/money"
import Sticker from "@modules/common/icons/sticker"
import { HttpTypes } from "@medusajs/types"

type SummaryProps = {
  cart: HttpTypes.StoreCart
}

const Summary = ({ cart }: SummaryProps) => {
  // Known with the page itself (the shop's number and this cart), so nothing moves later. Same rule as the server: items
  // before discount codes and shipping, in whole cents.
  const { orderMinimum } = useBag()
  const missing = Math.round(orderMinimum * 100) - Math.round((cart.item_subtotal ?? 0) * 100)
  const below = orderMinimum > 0 && missing > 0
  const money = (amount: number) => convertToLocale({ amount, currency_code: cart.currency_code })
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
      {below && (
        <p id="cart-minimum" className="rounded-btn border border-hairline-strong bg-panel px-3.5 py-3.5 text-body font-medium text-fg" data-testid="cart-minimum-notice">
          Add {money(missing / 100)} to reach the {money(orderMinimum)} order minimum.
        </p>
      )}
      <div className="rf-cart-checkout-dock">
        {below ? (
          // On a phone this bar is far from the sentence above, so the button says it too.
          <ActionButton size="lg" fullWidth disabled aria-describedby="cart-minimum" data-testid="checkout-button">
            Add {money(missing / 100)} to check out
          </ActionButton>
        ) : (
          <ActionButton href="/checkout" size="lg" fullWidth data-testid="checkout-button">
            Checkout
          </ActionButton>
        )}
      </div>
    </div>
  )
}

export default Summary
