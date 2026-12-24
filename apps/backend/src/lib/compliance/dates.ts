import { z } from "@medusajs/framework/zod"

// Filing and licence deadlines the store keeps for staff. Pure rules; the module stores the rows, the Today page and
// the weekly reminder email read them. No licence numbers or tax figures belong here: a title, a date and a short note.

export const COMPLIANCE_KINDS = ["sales_tax_filing", "licence_expiry", "licence_renewal", "other"] as const
export type ComplianceKind = (typeof COMPLIANCE_KINDS)[number]

export const KIND_LABELS: Record<ComplianceKind, string> = {
  sales_tax_filing: "Sales tax filing",
  licence_expiry: "Licence expiry",
  licence_renewal: "Licence renewal",
  other: "Other deadline",
}

/** Days before the due date a deadline counts as "due soon". Licences need long notice; a filing needs two weeks. */
export const LEAD_DAYS: Record<ComplianceKind, number> = {
  sales_tax_filing: 14,
  licence_expiry: 60,
  licence_renewal: 60,
  other: 14,
}

export type ComplianceRow = {
  id: string
  kind: ComplianceKind
  title: string
  /** YYYY-MM-DD, a calendar date with no time zone. */
  due_date: string
  notes: string | null
  done: boolean
}

export type ComplianceStatus = "overdue" | "due_soon" | "upcoming" | "done"

const validDay = (value: string): boolean => {
  const t = Date.parse(`${value}T00:00:00Z`)
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value
}

const dayNumber = (value: string) => Math.floor(Date.parse(`${value}T00:00:00Z`) / 86_400_000)

/** Calendar days from `today` to `due` (negative when past). Both are YYYY-MM-DD. */
export const daysUntil = (due: string, today: string): number => dayNumber(due) - dayNumber(today)

export function statusOf(row: Pick<ComplianceRow, "kind" | "due_date" | "done">, today: string): ComplianceStatus {
  if (row.done) return "done"
  const days = daysUntil(row.due_date, today)
  if (days < 0) return "overdue"
  return days <= LEAD_DAYS[row.kind] ? "due_soon" : "upcoming"
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").refine(validDay, "Not a real date.")

export const ComplianceDateInput = z
  .object({
    kind: z.enum(COMPLIANCE_KINDS),
    title: z.string().trim().min(1, "Give it a title.").max(120),
    due_date: day,
    notes: z.string().trim().max(1000).nullish(),
  })
  .strict()

export const ComplianceDateUpdate = z
  .object({
    kind: z.enum(COMPLIANCE_KINDS).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    due_date: day.optional(),
    notes: z.string().trim().max(1000).nullish(),
    done: z.boolean().optional(),
  })
  .strict()

/** Overdue first (oldest first), then due soon (soonest first), then upcoming, then done. */
export function sortDates<T extends Pick<ComplianceRow, "kind" | "due_date" | "done">>(rows: readonly T[], today: string): T[] {
  const rank = { overdue: 0, due_soon: 1, upcoming: 2, done: 3 } as const
  return [...rows].sort((a, b) => rank[statusOf(a, today)] - rank[statusOf(b, today)] || a.due_date.localeCompare(b.due_date))
}

export function summarizeDates(rows: readonly ComplianceRow[], today: string) {
  const counts = { overdue: 0, due_soon: 0, upcoming: 0, done: 0 }
  for (const r of rows) counts[statusOf(r, today)]++
  return { counts, rows: sortDates(rows, today) }
}

/** What the weekly email and the Today page raise: overdue and due soon, not done. */
export function reminderRows(rows: readonly ComplianceRow[], today: string): ComplianceRow[] {
  return sortDates(rows, today).filter((r) => {
    const s = statusOf(r, today)
    return s === "overdue" || s === "due_soon"
  })
}
