import type { HttpTypes } from "@medusajs/types"

/** Cash App provider ids look like pp_cashapp_default. */
export const isCashApp = (providerId?: string | null) => !!providerId?.startsWith("pp_cashapp")

export const formatUsd = (amount: string) => {
  const value = Number(amount)
  return Number.isFinite(value)
    ? value.toLocaleString("en-US", { style: "currency", currency: "USD" })
    : `$${amount}`
}

export const formatPayBy = (iso: string | null | undefined) => {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

/** True when any payment on the order went through the Cash App provider. */
export const hasCashAppPayment = (order: HttpTypes.StoreOrder) =>
  (order.payment_collections ?? []).some((collection) =>
    (collection.payments ?? []).some((payment) => isCashApp(payment.provider_id))
  )
