// Plain fetch against the admin's own origin (session cookie auth), like the Affiliates and Cash App pages.

export type EarnTier = { from_cents: number; rate_percent: number }

export type RewardsSettings = {
  program_enabled: boolean
  program_enabled_since: string | null
  earn_tiers: EarnTier[]
  earn_multiplier_percent: number
  hold_days: number
  min_redeem_order_cents: number
  max_redeem_percent: number
  min_cash_due_cents: number
}

export type RewardsSummary = {
  accounts_with_credit: number
  credit_cents: number
  reserved_cents: number
  pending_cents: number
  clawback_cents: number
  accounts_in_clawback: number
}

export type AccountRow = {
  customer_id: string
  email: string | null
  name: string | null
  store_credit_cents: number
  clawback_cents: number
}

export type BalanceSummary = {
  store_credit_cents: number
  clawback_cents: number
  reserved_cents: number
  pending_cents: number
  available_cents: number
}

export type LedgerRow = {
  id: string
  created_at: string
  reason: string
  label: string
  delta_credit_cents: number
  delta_clawback_cents: number
  note: string | null
  order_id: string | null
  order_display_id: string | null
  by: string | null
}

export type EarningRow = {
  id: string
  order_id: string
  order_display_id: string | null
  basis_cents: number
  rate_percent: number
  earned_cents: number
  target_cents: number
  applied_cents: number
  status: "pending" | "available" | "reversed"
  release_at: string | null
  created_at: string
}

export type CustomerRewards = {
  account: { id: string; customer_id: string } | null
  summary: BalanceSummary | null
  entries: LedgerRow[]
  earnings: EarningRow[]
  count: number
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

export const getSettings = () => request<{ settings: RewardsSettings }>("/admin/loyalty/settings")

export const saveSettings = (patch: Partial<Omit<RewardsSettings, "program_enabled_since">>) =>
  request<{ settings: RewardsSettings }>("/admin/loyalty/settings", { method: "POST", body: JSON.stringify(patch) })

export const getSummary = () => request<{ summary: RewardsSummary }>("/admin/loyalty/summary")

export const listAccounts = (params: { q?: string; limit?: number; offset?: number }) => {
  const search = new URLSearchParams()
  if (params.q) search.set("q", params.q)
  search.set("limit", String(params.limit ?? 25))
  search.set("offset", String(params.offset ?? 0))
  return request<{ accounts: AccountRow[]; count: number }>(`/admin/loyalty/accounts?${search.toString()}`)
}

export const getCustomerRewards = (customerId: string, limit = 50) =>
  request<CustomerRewards>(`/admin/loyalty/customers/${encodeURIComponent(customerId)}?limit=${limit}`)

export const adjustCustomer = (customerId: string, body: { amount_cents: number; reason: string; request_id: string }) =>
  request<{ entry_id: string; duplicate: boolean; summary: BalanceSummary }>(
    `/admin/loyalty/customers/${encodeURIComponent(customerId)}/adjust`,
    { method: "POST", body: JSON.stringify(body) }
  )

export const money = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100)

export const signedMoney = (cents: number) => `${cents > 0 ? "+" : cents < 0 ? "-" : ""}${money(Math.abs(cents))}`

export const newRequestId = () =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/-/g, "").slice(0, 32)
