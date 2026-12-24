import { request } from "./inventory-api"

// Admin client for /admin/compliance-dates. Mirrors src/lib/compliance (the admin bundle does not import backend code).

export type DateKind = "sales_tax_filing" | "licence_expiry" | "licence_renewal" | "other"
export type DateStatus = "overdue" | "due_soon" | "upcoming" | "done"

export const KIND_LABELS: Record<DateKind, string> = {
  sales_tax_filing: "Sales tax filing",
  licence_expiry: "Licence expiry",
  licence_renewal: "Licence renewal",
  other: "Other deadline",
}

export type ComplianceDateRow = {
  id: string
  kind: DateKind
  title: string
  due_date: string
  notes: string | null
  done: boolean
  status: DateStatus
  days_until: number
}

export type ComplianceDates = {
  today: string
  counts: Record<DateStatus, number>
  dates: ComplianceDateRow[]
}

export const getComplianceDates = () => request<ComplianceDates>("/admin/compliance-dates")

export const addComplianceDate = (body: { kind: DateKind; title: string; due_date: string; notes?: string }) =>
  request<{ id: string }>("/admin/compliance-dates", { method: "POST", body: JSON.stringify(body) })

export const updateComplianceDate = (id: string, body: Partial<{ kind: DateKind; title: string; due_date: string; notes: string; done: boolean }>) =>
  request<{ id: string }>(`/admin/compliance-dates/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify(body) })

export const whenLabel = (days: number): string =>
  days < 0 ? `${-days} day${days === -1 ? "" : "s"} overdue` : days === 0 ? "Due today" : `In ${days} day${days === 1 ? "" : "s"}`
