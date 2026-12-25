import { formatDeadline } from "@lib/util/order-date"
import type { HttpTypes } from "@medusajs/types"

/** Cash App provider ids look like pp_cashapp_default. */
export const isCashApp = (providerId?: string | null) => !!providerId?.startsWith("pp_cashapp")

export const formatUsd = (amount: string) => {
  const value = Number(amount)
  return Number.isFinite(value)
    ? value.toLocaleString("en-US", { style: "currency", currency: "USD" })
    : `$${amount}`
}

export const formatPayBy = (iso: string | null | undefined) => formatDeadline(iso) || null

type OrderPayment = NonNullable<NonNullable<HttpTypes.StoreOrder["payment_collections"]>[number]["payments"]>[number]

/** The payment an order stands on: a try that failed was cancelled, and the customer paid in another way after it. */
export const livePayment = (payments?: OrderPayment[] | null): OrderPayment | undefined =>
  payments?.find((payment) => !(payment as { canceled_at?: string | null }).canceled_at) ?? payments?.[0]

/** True when the order stands on a Cash App payment, not on one that was cancelled for another way to pay. */
export const hasCashAppPayment = (order: HttpTypes.StoreOrder) =>
  (order.payment_collections ?? []).some((collection) => isCashApp(livePayment(collection.payments)?.provider_id))
