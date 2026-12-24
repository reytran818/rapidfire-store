// Plain fetch against the admin's own origin (session cookie auth), like the Cash App page.

export type Totals = {
  pending: number
  approved: number
  paid: number
  clawback: number
  balance: number
  referral_count: number
  currency_code: string
}

export type Settings = {
  program_enabled: boolean
  default_rate_percent: number
  attribution_window_days: number
  hold_days: number
  allow_checkout_code: boolean
  accept_applications: boolean
}

export type AffiliateRow = {
  id: string
  name: string
  email: string
  status: "pending" | "active" | "paused" | "rejected"
  source: "staff" | "application"
  customer_id: string | null
  commission_rate_percent: number | null
  codes: string[]
  clicks: number
  totals: Totals
  created_at: string
}

export type ListResponse = {
  affiliates: AffiliateRow[]
  count: number
  limit: number
  offset: number
  pending_applications: number
  totals: Totals
  settings: Settings
}

export type Referral = {
  id: string
  affiliate_id: string
  code: string
  order_id: string
  order_display_id: string | null
  status: "pending" | "approved" | "paid" | "reversed" | "rejected"
  reason: string | null
  currency_code: string
  basis_amount: number
  rate_percent: number
  accrued_amount: number
  commission_amount: number
  paid_out_amount: number | null
  clawback_settled_amount: number
  refunded_ratio: number
  ordered_at: string | null
  paid_at: string | null
  eligible_at: string | null
  approved_at: string | null
  payout_id: string | null
}

export type Detail = {
  affiliate: {
    id: string
    name: string
    email: string
    status: AffiliateRow["status"]
    source: string
    customer_id: string | null
    customer_email: string | null
    commission_rate_percent: number | null
    effective_rate_percent: number
    payout_method: string | null
    payout_details: string | null
    notes: string | null
    terms_accepted_at: string | null
    applicant_website: string | null
    applicant_message: string | null
  }
  codes: Array<{ id: string; code: string; active: boolean; promotion_code: string | null; clicks: number; link: string }>
  referrals: Referral[]
  ledger: Array<{
    id: string
    referral_id: string | null
    payout_id: string | null
    kind: "accrual" | "adjustment" | "payout"
    amount: number
    reason: string | null
    created_by: string | null
    created_at: string | null
  }>
  payouts: Array<{
    id: string
    amount: number
    clawback_netted: number
    method: string
    reference: string | null
    paid_on: string | null
    note: string | null
    created_by: string | null
    referral_count: number
  }>
  totals: Totals
  settings: Settings
}

export type OrderReferral = {
  referral: Referral | null
  affiliate?: { id: string; name: string; status: string } | null
  code?: string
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

const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) })

export const listAffiliates = (params: { q?: string; status?: string; offset: number; limit: number }) => {
  const qs = new URLSearchParams({ offset: String(params.offset), limit: String(params.limit) })
  if (params.q) qs.set("q", params.q)
  if (params.status) qs.set("status", params.status)
  return request<ListResponse>(`/admin/affiliates${qs.size ? `?${qs}` : ""}`)
}
export const getAffiliate = (id: string) => request<Detail>(`/admin/affiliates/${id}`)
export const createAffiliate = (body: Record<string, unknown>) => request<{ affiliate: { id: string } }>("/admin/affiliates", json("POST", body))
export const updateAffiliate = (id: string, body: Record<string, unknown>) => request<Detail>(`/admin/affiliates/${id}`, json("PATCH", body))
export const addCode = (id: string, body: { code?: string; promotion_code?: string | null }) =>
  request(`/admin/affiliates/${id}/codes`, json("POST", body))
export const updateCode = (id: string, codeId: string, body: { active?: boolean; promotion_code?: string | null }) =>
  request(`/admin/affiliates/${id}/codes/${codeId}`, json("PATCH", body))
export const recordPayout = (
  id: string,
  body: { referral_ids: string[]; method: string; reference?: string | null; paid_on: string; note?: string | null; amount?: number | null }
) => request(`/admin/affiliates/${id}/payouts`, json("POST", body))
export const getSettings = () => request<{ settings: Settings }>("/admin/affiliates/settings")
export const saveSettings = (body: Partial<Settings>) => request<{ settings: Settings }>("/admin/affiliates/settings", json("POST", body))
export const getOrderReferral = (orderId: string) => request<OrderReferral>(`/admin/affiliates/orders/${orderId}`)
export const withholdReferral = (id: string, reason: string) =>
  request(`/admin/affiliates/referrals/${id}/withhold`, json("POST", { reason }))
export const reconcileReferral = (id: string) => request(`/admin/affiliates/referrals/${id}/reconcile`, json("POST", {}))

export const money = (amount: number, currency = "usd") =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(amount)

export const formatDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "-"

export const STATUS_COLOR: Record<string, "green" | "orange" | "grey" | "red" | "blue" | "purple"> = {
  active: "green",
  pending: "orange",
  paused: "grey",
  rejected: "red",
  approved: "blue",
  paid: "green",
  reversed: "grey",
}

export const REFERRAL_STATUS_LABEL: Record<string, string> = {
  pending: "Pending",
  approved: "Approved",
  paid: "Paid out",
  reversed: "Reversed",
  rejected: "Refused",
}

export const reasonLabel = (reason: string) =>
  reason.startsWith("withheld: ") ? `Withheld by staff: ${reason.slice(10)}` : (REASON_LABEL[reason] ?? reason)

export const REASON_LABEL: Record<string, string> = {
  self_referral: "Self-referral",
  no_commission_basis: "No commission basis",
}
