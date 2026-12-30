import { ApiError } from "./inventory-api"
// Admin-side client for /admin/email/* and /admin/abandoned-carts (plain fetch, session cookie auth).
// Types mirror src/lib/lifecycle and src/lib/email (the admin bundle does not import backend code).

export type LifecycleSettings = {
  abandoned_enabled: boolean
  abandoned_enabled_at: string | null
  abandoned_first_delay_hours: number
  abandoned_second_delay_hours: number
  abandoned_require_opt_in: boolean
  welcome_enabled: boolean
  welcome_coupon_code: string | null
  cashapp_reminder_enabled: boolean
  cashapp_reminder_hours_before: number
  reorder_reminders_enabled: boolean
  campaigns_enabled: boolean
}

export type Readiness = {
  provider: "local" | "resend" | "sendgrid" | "none"
  sends_real_email: boolean
  postal_address_set: boolean
  compliance_footer_set: boolean
  marketing_blocked: boolean
  marketing_blockers: string[]
  dev_allowlist_active: boolean
}

export type SettingsResponse = { settings: LifecycleSettings; readiness: Readiness }

export type AbandonedStats = {
  reminded: number
  emails_sent: number
  recovered: number
  recovery_rate_percent: number
  recovered_value_cents: number
  stopped: number
  active: number
}

export type AbandonedRow = {
  id: string
  cart_id: string
  email: string
  items: number
  value_cents: number
  currency_code: string | null
  status: "active" | "recovered" | "stopped"
  stop_reason: string | null
  reminders_sent: number
  send_failures: number
  first_reminder_at: string | null
  last_reminder_at: string | null
  recovered_at: string | null
  recovered_order_id: string | null
  recovered_value_cents: number | null
}

export type EmailLogRow = {
  id: string
  to: string
  template: string | null
  subject: string | null
  status: "pending" | "success" | "failure"
  created_at: string
  provider_message_id: string | null
  trigger: string | null
  resource_type: string | null
  resource_id: string | null
  superseded: boolean
  retryable: boolean
  retry_note: string | null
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
  const body = (await response.json().catch(() => null)) as (T & { message?: string; note?: string; reason?: string }) | null
  if (!response.ok) {
    throw new ApiError(body?.message ?? body?.note ?? body?.reason ?? `Request failed (${response.status})`, response.status)
  }
  return body as T
}

export const getSettings = () => request<SettingsResponse>("/admin/email/settings")
export const saveSettings = (patch: Partial<LifecycleSettings>) =>
  request<SettingsResponse>("/admin/email/settings", { method: "POST", body: JSON.stringify(patch) })
export const getAbandoned = (offset: number, limit: number) =>
  request<{ reconcile_failed: boolean; recovery_checked_at: string | null; stats: AbandonedStats; carts: AbandonedRow[]; count: number; limit: number; offset: number }>(
    `/admin/abandoned-carts?${new URLSearchParams({ offset: String(offset), limit: String(limit) })}`
  )
export const getEmailLog = (params: { status?: string; offset?: number; limit?: number }) => {
  const qs = new URLSearchParams()
  if (params.status) qs.set("status", params.status)
  qs.set("limit", String(params.limit ?? 25))
  qs.set("offset", String(params.offset ?? 0))
  return request<{ emails: EmailLogRow[]; count: number }>(`/admin/email/log?${qs}`)
}
export const retryEmail = (id: string) =>
  request<{ ok: true; status: "sent" | "failed" | "skipped"; note?: string }>(`/admin/email/log/${id}/retry`, { method: "POST" })

// ---- Email campaigns ("store news") -------------------------------------------------------------------------------------

export type Campaign = {
  name: string
  subject: string
  headline: string
  paragraphs: string[]
  shop_link: boolean
}

export type CampaignSummary = {
  enabled: boolean
  audience: number
  test_addresses: number
  provider: "local" | "resend" | "sendgrid" | "none"
  sends_real_email: boolean
  blockers: string[]
  dev_allowlist_active: boolean
  postal_address_set: boolean
  limits: { name: number; nameMin: number; subject: number; headline: number; paragraphs: number; paragraph: number; batch_default: number; batch_max: number }
}

export type ScreenFinding = { rule: string; severity: "block" | "flag"; match: string; message: string }

export type CampaignPreview = {
  campaign_id: string
  sendable: boolean
  screening: { flagged: boolean; blocked: boolean; violations: ScreenFinding[] }
  subject: string
  html: string
  text: string
  already_sent: number | null
}

export type CampaignBatch = {
  campaign_id: string
  processed: number
  sent: number
  failed: number
  skipped: Record<string, number>
  next_cursor: string | null
  done: boolean
  stopped?: "too_many_failures"
}

export const getCampaignSummary = () => request<CampaignSummary>("/admin/email/campaigns")
export const previewCampaign = (campaign: Campaign) =>
  request<CampaignPreview>("/admin/email/campaigns/preview", { method: "POST", body: JSON.stringify({ campaign }) })
export const testCampaign = (campaign: Campaign) =>
  request<{ campaign_id: string; addresses: number; sent: number; failed: number; skipped: Record<string, number> }>(
    "/admin/email/campaigns/test",
    { method: "POST", body: JSON.stringify({ campaign }) }
  )
export const sendCampaignBatch = (campaign: Campaign, cursor: string | null, acknowledgeFlags: boolean) =>
  request<CampaignBatch>("/admin/email/campaigns/send", {
    method: "POST",
    body: JSON.stringify({ campaign, cursor, acknowledge_flags: acknowledgeFlags }),
  })

export const money = (cents: number, currency: string | null) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: (currency || "usd").toUpperCase() }).format(cents / 100)
export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "")
