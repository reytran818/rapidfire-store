import { convertToLocale } from "@lib/util/money"
import { paymentPricingLines } from "@lib/util/payment-pricing"
import { HttpTypes } from "@medusajs/types"

type OrderSummaryProps = {
  order: HttpTypes.StoreOrder
}

const OrderSummary = ({ order }: OrderSummaryProps) => {
  const getAmount = (amount?: number | null) => {
    // Free shipping and an order paid with store credit are $0.00, not an empty place.
    if (amount === undefined || amount === null) {
      return
    }

    return convertToLocale({
      amount,
      currency_code: order.currency_code,
    })
  }

  // Store credit paid on the order (Medusa also books refunds as credit lines; only ours is a payment).
  const storeCredit = (
    (order as unknown as { credit_lines?: Array<{ amount?: number | null; reference?: string | null }> })
      .credit_lines ?? []
  ).reduce(
    (sum, line) =>
      line?.reference === "store-credit" ? sum + Number(line.amount ?? 0) : sum,
    0
  )

  return (
    <div>
      <h2 className="text-base-semi">Order Summary</h2>
      <div className="text-small-regular text-ui-fg-base my-2">
        <div className="flex items-center justify-between text-base-regular text-ui-fg-base mb-2">
          <span>Subtotal</span>
          {/* Items with their included tax, net of discounts: the rows below and the total add up to what was charged. */}
          <span>{getAmount(order.item_total)}</span>
        </div>
        <div className="flex flex-col gap-y-1">
          {order.gift_card_total > 0 && (
            <div className="flex items-center justify-between">
              <span>Discount</span>
              <span>- {getAmount(order.gift_card_total)}</span>
            </div>
          )}
          {paymentPricingLines(
            (order as unknown as { credit_lines?: Parameters<typeof paymentPricingLines>[0] }).credit_lines
          ).map((line) => (
            <div key={line.kind} className="flex items-center justify-between">
              <span>{line.label}</span>
              <span
                data-testid={line.kind === "discount" ? "order-crypto-discount" : "order-cashapp-fee"}
                data-value={line.amount}
              >
                {line.kind === "discount" ? "- " : "+ "}
                {getAmount(line.amount)}
              </span>
            </div>
          ))}
          {storeCredit > 0 && (
            <div className="flex items-center justify-between">
              <span>Store credit</span>
              <span data-testid="order-store-credit" data-value={storeCredit}>
                - {getAmount(storeCredit)}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between">
            <span>Shipping</span>
            <span>{getAmount(order.shipping_total)}</span>
          </div>
        </div>
        <div className="h-px w-full border-b border-hairline border-dashed my-4" />
        <div className="flex items-center justify-between text-base-regular text-ui-fg-base mb-2">
          <span>Total</span>
          <span>{getAmount(order.total)}</span>
        </div>
        {order.discount_total > 0 && (
          <p className="text-small-regular text-ui-fg-interactive" data-testid="order-discount">
            You saved {getAmount(order.discount_total)}
          </p>
        )}
        {/* Prices include tax, so there is no tax line to add up. */}
        <p className="text-small-regular text-ui-fg-subtle" data-testid="order-tax-included">
          {order.tax_total
            ? `Tax included (${getAmount(order.tax_total)})`
            : "Tax included"}
        </p>
      </div>
    </div>
  )
}

export default OrderSummary
