"use client"

import type { CheckoutTotals } from "@lib/util/checkout-view"
import { convertToLocale } from "@lib/util/money"
import CartTotals from "@modules/common/components/cart-totals"
import ChevronDown from "@modules/common/icons/chevron-down"
import Sticker from "@modules/common/icons/sticker"
import { clsx as clx } from "clsx"
import React, { useState } from "react"

/** What is bought and what it costs. Folded on phones and tablets, where the total stands on the button too; always open beside the form. */
export default function Summary({ totals, count, children }: { totals: CheckoutTotals; count: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section
      aria-labelledby="checkout-totals-title"
      className="rf-checkout-totals rf-cart-summary rf-cart-summary--compact min-w-0"
      data-rf-accent="receipt"
    >
      <h2 id="checkout-totals-title" className="rf-summary-title">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="checkout-summary"
          onClick={() => setOpen(!open)}
          className="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-3 text-left desktop:hidden"
          data-testid="checkout-summary-toggle"
        >
          <span>
            Your order <span className="font-ui text-note font-normal text-fg-muted">{count === 1 ? "1 item" : `${count} items`}</span>
          </span>
          <span className="flex items-center gap-2 tabular-nums">
            {convertToLocale({ amount: totals.total, currency_code: totals.currency_code })}
            <ChevronDown className={clx("text-fg-muted transition-transform duration-fast", open && "rotate-180")} />
          </span>
        </button>
        <span className="hidden items-center justify-between gap-2 desktop:flex">
          Your order
          <Sticker shape="receipt" size={18} />
        </span>
      </h2>
      <div id="checkout-summary" className={clx("gap-4 pt-3 desktop:grid", open ? "grid" : "hidden")}>
        {children}
        <CartTotals totals={totals} />
      </div>
    </section>
  )
}
