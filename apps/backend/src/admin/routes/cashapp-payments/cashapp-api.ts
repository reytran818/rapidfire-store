// Plain fetch against the admin's own origin (session cookie auth).

export type CashAppEvent = {
  action: string
  actor_type: "customer" | "staff" | "system"
  actor_id: string | null
  details: Record<string, unknown> | null
  created_at: string | null
}

export type CashAppPayment = {
  payment_id: string
  order_id: string | null
  display_id: number | null
  email: string | null
  order_status: string | null
  active_fulfillments: number
  status: "awaiting_payment" | "paid" | "canceled"
  reference: string | null
  cashtag: string | null
  amount: string
  amount_cents: number
  currency_code: string
  placed_at: string | null
  age_hours: number | null
  auto_cancel_at: string | null
  customer_reported_name: string | null
  customer_reported_at: string | null
  captured_at: string | null
  captured_by: string | null
  cashapp_txn_id: string | null
  staff_note: string | null
  canceled_at: string | null
  canceled_by: string | null
  cancel_reason: string | null
  events?: CashAppEvent[]
}

export type CashAppListResponse = {
  payments: CashAppPayment[]
  count: number
  total?: number
  truncated?: boolean
  limit: number
  offset: number
  config: {
    cashtag: string | null
    auto_cancel_hours: number
    reported_grace_hours: number
    problems: string[]
  }
}

export type AutoCancelSummary = {
  checked: number
  canceled: Array<{ order_id: string; display_id: number | null; reference: string | null }>
  waiting: number
  waiting_reported: Array<{ order_id: string; reference: string | null; due_at: string }>
  needs_staff: Array<{ order_id: string; reference: string | null; reason: string }>
  errors: Array<{ payment_id: string; message: string }>
  window_hours: number
  dry_run: boolean
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "include",
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
  })
  const body = (await response.json().catch(() => null)) as (T & { message?: string }) | null
  if (!response.ok) {
    throw new Error(body?.message ?? `Request failed (${response.status})`)
  }
  return body as T
}

export const listAwaiting = (offset: number, limit: number, filters: { q?: string; saysPaid?: boolean } = {}) =>
  request<CashAppListResponse>(
    `/admin/cashapp/payments?${new URLSearchParams({
      offset: String(offset),
      limit: String(limit),
      ...(filters.q?.trim() ? { q: filters.q.trim() } : {}),
      ...(filters.saysPaid ? { says_paid: "1" } : {}),
    })}`
  )

export const getOrderCashApp = (orderId: string) =>
  request<{ cashapp: CashAppPayment | null }>(`/admin/cashapp/orders/${orderId}`)

export const markPaid = (
  paymentId: string,
  body: { amount_received: string; cashapp_txn_id: string; note?: string }
) =>
  request<{ already_captured: boolean; payment: CashAppPayment }>(
    `/admin/cashapp/payments/${paymentId}/capture`,
    { method: "POST", body: JSON.stringify(body) }
  )

export const cancelUnpaid = (paymentId: string, reason?: string) =>
  request<{ already_canceled: boolean; payment: CashAppPayment }>(
    `/admin/cashapp/payments/${paymentId}/cancel`,
    { method: "POST", body: JSON.stringify(reason ? { reason } : {}) }
  )

export const runAutoCancel = (dryRun: boolean) =>
  request<AutoCancelSummary>("/admin/cashapp/auto-cancel", {
    method: "POST",
    body: JSON.stringify({ dry_run: dryRun }),
  })

/** Email of an admin user, for "confirmed by". Falls back to the id. */
export const getUserLabel = async (userId: string) => {
  try {
    const { user } = await request<{ user: { email?: string } }>(`/admin/users/${userId}`)
    return user.email ?? userId
  } catch {
    return userId
  }
}

export const formatMoney = (amount: string, currency = "usd") =>
  `${currency.toLowerCase() === "usd" ? "$" : ""}${Number(amount).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

export const formatAge = (hours: number | null) => {
  if (hours === null) return "-"
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`
  if (hours < 48) return `${Math.round(hours)} h`
  return `${Math.floor(hours / 24)} d ${Math.round(hours % 24)} h`
}

export const formatDateTime = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "-"

export const EVENT_LABEL: Record<string, string> = {
  order_placed: "Order placed",
  customer_reported: "Customer reported paying",
  payment_captured: "Payment captured",
  marked_paid: "Marked paid",
  payment_canceled: "Payment canceled",
  canceled_unpaid: "Canceled as unpaid",
  auto_canceled: "Auto-canceled (unpaid)",
}
