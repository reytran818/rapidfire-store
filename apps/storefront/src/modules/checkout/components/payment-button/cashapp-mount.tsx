"use client"

import { HttpTypes } from "@medusajs/types"
import dynamic from "next/dynamic"
import type { ComponentType } from "react"

type CashAppPaymentProps = { paymentSession: HttpTypes.StorePaymentSession }

/**
 * MOUNT POINT for the Cash App lane.
 *
 * The component itself lives in `modules/checkout/components/cashapp-payment`
 * (owned by that lane, not by this file). It is loaded with a dynamic import
 * that falls back to a short notice if the module fails to load, and it is
 * only ever rendered when the selected payment provider id starts with
 * `pp_cashapp` (see `isCashAppProvider` in lib/constants.tsx and the callers
 * in payment-button and the payment step).
 *
 * Expected export: `CashAppPayment` (or the default export) taking
 * `{ paymentSession }`.
 *
 * NOTE: a bundler resolves the import path at build time, so if the folder
 * were deleted the build would fail; while it exists, a runtime load failure
 * degrades to the notice below instead of breaking checkout.
 */
const Missing: ComponentType<CashAppPaymentProps> = () => (
  <p className="text-body text-fg-muted" role="status">
    Cash App payment details are not available yet. Choose another payment
    method.
  </p>
)

const CashAppPayment = dynamic<CashAppPaymentProps>(
  () =>
    import("@modules/checkout/components/cashapp-payment")
      .then(
        (m) =>
          ((m as { CashAppPayment?: ComponentType<CashAppPaymentProps> })
            .CashAppPayment ??
            (m as { default?: ComponentType<CashAppPaymentProps> }).default ??
            Missing) as ComponentType<CashAppPaymentProps>
      )
      .catch(() => Missing),
  { ssr: false, loading: () => <div className="skeleton h-40 w-full" aria-busy="true" /> }
)

export default CashAppPayment
