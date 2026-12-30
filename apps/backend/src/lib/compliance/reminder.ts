import type { EmailRuntimeConfig } from "../email/config"
import { recipientsFor } from "../email/recipients"
import { digest, type ResolverContainer, sendEmail } from "../email/send"
import { type Block, renderDocument, type RenderedEmail } from "../../modules/email/templates"
import { weekKey } from "../forecasting/brief"
import { dayKey } from "../forecasting/engine"
import { daysUntil, KIND_LABELS, reminderRows, statusOf, type ComplianceRow } from "./dates"

// Weekly deadline reminder for staff (Mondays, from 08:00 Los Angeles), to STAFF_ALERT_EMAILS. Overdue and due-soon
// dates only; nothing is sent when there are none. Titles and dates only, never a tax figure or licence number.

export const COMPLIANCE_REMINDER_TEMPLATE = "staff-compliance-reminder"
export const COMPLIANCE_REMINDER_TRIGGER = "compliance.weekly-reminder"
const MAX_LINES = 40

const when = (r: ComplianceRow, today: string) => {
  const days = daysUntil(r.due_date, today)
  if (days < 0) return `${-days} day${days === -1 ? "" : "s"} overdue`
  return days === 0 ? "due today" : `due in ${days} day${days === 1 ? "" : "s"}`
}

export function renderComplianceReminder(rows: readonly ComplianceRow[], today: string, config: EmailRuntimeConfig): RenderedEmail {
  const lines = reminderRows(rows, today)
  const overdue = lines.filter((r) => statusOf(r, today) === "overdue")
  const soon = lines.filter((r) => statusOf(r, today) === "due_soon")
  const item = (r: ComplianceRow) => `${KIND_LABELS[r.kind]}: ${r.title} (${r.due_date}, ${when(r, today)})`
  const section = (title: string, list: ComplianceRow[]): Block[] =>
    list.length === 0
      ? []
      : [{ type: "list", title: `${title} (${list.length})`, items: [...list.slice(0, MAX_LINES).map(item), ...(list.length > MAX_LINES ? [`...and ${list.length - MAX_LINES} more.`] : [])] }]
  return renderDocument(
    {
      subject: `Deadlines: ${overdue.length} overdue, ${soon.length} due soon`,
      preheader: `${overdue.length} overdue and ${soon.length} due soon.`,
      heading: "Filing and licence deadlines",
      blocks: [
        ...section("Overdue", overdue),
        ...section("Due soon", soon),
        { type: "link", label: "Open the deadlines in the admin:", url: `${config.backendUrl}/app/compliance-dates` },
      ],
    },
    { storefrontUrl: config.storefrontUrl, complianceFooter: config.complianceFooter, supportEmail: config.supportEmail }
  )
}

export type ReminderResult = { status: "sent" | "nothing_due" | "no_recipients"; due: number; sent: number; skipped: number; failed: number }

/** One email per recipient per Monday (the idempotency key carries the week), so a rerun or retry never doubles it. */
export async function deliverComplianceReminder(
  scope: ResolverContainer,
  rows: readonly ComplianceRow[],
  config: EmailRuntimeConfig,
  now: number
): Promise<ReminderResult> {
  const today = dayKey(now)
  const due = reminderRows(rows, today).length
  const none = { sent: 0, skipped: 0, failed: 0 }
  if (due === 0) return { status: "nothing_due", due, ...none }
  if (recipientsFor(config, "compliance").length === 0) return { status: "no_recipients", due, ...none }
  const rendered = renderComplianceReminder(rows, today, config)
  const week = weekKey(now)
  const counts = { ...none }
  for (const to of recipientsFor(config, "compliance")) {
    const result = await sendEmail(
      scope,
      {
        to,
        template: COMPLIANCE_REMINDER_TEMPLATE,
        rendered,
        idempotencyKey: `${COMPLIANCE_REMINDER_TEMPLATE}:${week}:${digest(to, 10)}`,
        trigger: COMPLIANCE_REMINDER_TRIGGER,
        resource: { type: "compliance_reminder", id: week },
      },
      config
    )
    counts[result.status]++
  }
  return { status: "sent", due, ...counts }
}
