"use client"

import { convertToLocale } from "@lib/util/money"
import { paymentPricingLines } from "@lib/util/payment-pricing"
import React from "react"

type CartTotalsProps = {
  totals: {
    total?: number | null
    subtotal?: number | null
    tax_total?: number | null
    currency_code: string
    /** Items with their included tax, net of item discounts. */
    item_total?: number | null
    /** Shipping with its included tax, net of shipping discounts. */
    shipping_total?: number | null
    discount_total?: number | null
    /** Credit lines on the cart; the store-credit one is shown as its own row (the total already includes it). */
    credit_lines?: Array<{ amount?: number | null; reference?: string | null } | null> | null
    /** A cart passes its methods: an empty list means no delivery method is chosen yet, so shipping is not in the total. */
    shipping_methods?: unknown[] | null
  }
}

/** Shown in place of a price while the cart has no delivery method: shipping is not in the total yet. */
export const SHIPPING_PENDING_TEXT = "Calculated at checkout"

const CartTotals: React.FC<CartTotalsProps> = ({ totals }) => {
  // The item and shipping rows carry their included tax and are already net of discounts, so they add up to the
  // total with the credit lines below. A discount is shown as a saving, not as a row that would be taken off twice.
  const { currency_code, total, tax_total, item_total, shipping_total, discount_total } = totals
  // Every cost is shown before payment: a cart with no delivery method yet must not read as "$0.00 shipping" and a
  // total that already includes it. Only a cart's own empty method list says so (an order always has its methods).
  const shippingPending = Array.isArray(totals.shipping_methods) && totals.shipping_methods.length === 0
  const storeCredit = (totals.credit_lines ?? []).reduce(
    (sum, line) =>
      line?.reference === "store-credit" ? sum + Number(line.amount ?? 0) : sum,
    0
  )

  return (
    <div className="rf-cart-totals">
      <div className="flex flex-col gap-y-2 txt-medium text-ui-fg-subtle ">
        <div className="flex items-center justify-between">
          <span>Subtotal (before shipping)</span>
          <span data-testid="cart-subtotal" data-value={item_total || 0}>
            {convertToLocale({ amount: item_total ?? 0, currency_code })}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span>Shipping</span>
          <span data-testid="cart-shipping" data-value={shippingPending ? "pending" : shipping_total || 0}>
            {shippingPending ? SHIPPING_PENDING_TEXT : convertToLocale({ amount: shipping_total ?? 0, currency_code })}
          </span>
        </div>
        {paymentPricingLines(totals.credit_lines).map((line) => (
          <div key={line.kind} className="flex items-center justify-between">
            <span>
              {line.label}
              {line.percent ? ` (${line.percent}%)` : ""}
            </span>
            <span
              className={line.kind === "discount" ? "text-ui-fg-interactive" : undefined}
              data-testid={line.kind === "discount" ? "cart-crypto-discount" : "cart-cashapp-fee"}
              data-value={line.amount}
            >
              {line.kind === "discount" ? "- " : "+ "}
              {convertToLocale({ amount: line.amount, currency_code })}
            </span>
          </div>
        ))}
        {storeCredit > 0 && (
          <div className="flex items-center justify-between">
            <span>Store credit</span>
            <span
              className="text-ui-fg-interactive"
              data-testid="cart-store-credit"
              data-value={storeCredit}
            >
              -{" "}
              {convertToLocale({ amount: storeCredit, currency_code })}
            </span>
          </div>
        )}
      </div>
      <div className="h-px w-full border-b border-hairline my-4" />
      <div className="flex items-center justify-between text-ui-fg-base mb-2 txt-medium ">
        <span>{shippingPending ? "Total before shipping" : "Total"}</span>
        <span
          className="txt-xlarge-plus"
          data-testid="cart-total"
          data-value={total || 0}
        >
          {convertToLocale({ amount: total ?? 0, currency_code })}
        </span>
      </div>
      {!!discount_total && (
        <p className="txt-small text-ui-fg-interactive" data-testid="cart-discount" data-value={discount_total}>
          You save {convertToLocale({ amount: discount_total, currency_code })}
        </p>
      )}
      {/* Prices include tax, so there is no tax line to add up. */}
      <p className="txt-small text-ui-fg-subtle" data-testid="cart-tax-included" data-value={tax_total || 0}>
        {tax_total
          ? `Tax included (${convertToLocale({ amount: tax_total, currency_code })})`
          : "Tax included"}
      </p>
      <div className="h-px w-full border-b border-hairline mt-4" />
    </div>
  )
}

export default CartTotals
