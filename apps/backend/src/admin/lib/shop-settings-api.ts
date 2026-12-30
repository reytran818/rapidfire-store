import { ApiError } from "./inventory-api"
// Admin-side client for /admin/shop-settings (plain fetch, session cookie). Types mirror lib/shop-settings/admin.ts.

export type SettingView = {
  key: string
  label: string
  help: string
  kind: "boolean" | "integer" | "number" | "text" | "email" | "email_list" | "enum_list" | "email_copy"
  limits: { min?: number; max?: number; maxLength?: number; maxItems?: number; options?: string[] } | null
  multiline: boolean
  used_by: string
  applies_note: string | null
  default: unknown
  value: unknown
  source: "stored" | "server" | "default"
  version: number
  changed_at: string | null
  changed_by: string | null
  server_value: unknown
}

export type GroupView = {
  id: "business" | "alerts" | "emails" | "orders" | "dashboard" | "photos"
  title: string
  blurb: string
  links: Array<{ label: string; path: string; note: string }>
  settings: SettingView[]
}

export type EmailView = {
  id: string
  label: string
  audience: "customer" | "staff"
  when: string
  editable: boolean
  placeholders: string[]
  optional: null | { kind: "own"; key: string } | { kind: "page"; page: string; path: string }
  switch_on: boolean | null
  switch_key: string | null
  switch_version: number | null
  copy: { subject?: string; intro?: string }
  copy_key: string | null
  copy_version: number
}

export type ShopSettingsView = {
  groups: GroupView[]
  emails: EmailView[]
  dashboard_blocks: ReadonlyArray<{ id: string; label: string; locked: boolean }>
  server: Array<{ name: string; why: string; set: boolean }>
  readiness: { provider: string; sends_real_email: boolean; marketing_blockers: string[]; missing: string[]; production?: boolean; marketing_needs?: string[] }
}

export type Change = { key: string; value: unknown; version: number }
export type Reset = { key: string; version: number }

export class ConflictError extends Error {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "include",
    ...init,
    headers: { Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}) },
  })
  const body = (await response.json().catch(() => null)) as (T & { message?: string }) | null
  if (!response.ok) {
    const message = body?.message ?? `Request failed (${response.status})`
    throw response.status === 409 ? new ConflictError(message) : new ApiError(message, response.status)
  }
  return body as T
}

export const getShopSettings = () => request<ShopSettingsView>("/admin/shop-settings")
export const saveShopSettings = (group: string, body: { changes?: Change[]; resets?: Reset[] }) =>
  request<{ saved: string[]; view: ShopSettingsView }>(`/admin/shop-settings/groups/${group}`, { method: "POST", body: JSON.stringify(body) })
export const previewEmail = (template: string, copy: { subject?: string; intro?: string } | null) =>
  request<{ subject: string; html: string; text: string }>("/admin/shop-settings/email-preview", { method: "POST", body: JSON.stringify({ template, ...(copy ? { copy } : {}) }) })
export const sendTestEmail = (template: string, copy: { subject?: string; intro?: string } | null) =>
  request<{ status: "sent" | "skipped" | "failed"; reason: string | null; provider: string }>("/admin/shop-settings/email-test", { method: "POST", body: JSON.stringify({ template, ...(copy ? { copy } : {}) }) })

/** Pure helpers (unit tested). */
export const SOURCE_LABEL = { stored: "Set here", server: "From the server", default: "Default" } as const

export function listToText(value: unknown): string {
  return Array.isArray(value) ? value.join("\n") : ""
}
export function textToList(text: string): string[] {
  return text.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean)
}
export function moveBlock(order: string[], id: string, dir: -1 | 1): string[] {
  const i = order.indexOf(id)
  const j = i + dir
  // The current order block (index 0) never moves and nothing moves above it.
  if (id === "current" || i < 0 || j < 1 || j >= order.length) return order
  const next = order.slice()
  ;[next[i], next[j]] = [next[j], next[i]]
  return next
}
export function toggleBlock(order: string[], id: string): string[] {
  if (id === "current") return order
  return order.includes(id) ? order.filter((b) => b !== id) : [...order, id]
}
