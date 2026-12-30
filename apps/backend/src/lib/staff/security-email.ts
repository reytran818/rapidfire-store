import { type Block, type Brand, type RenderedEmail, oneLine, renderDocument } from "../../modules/email/templates/layout"

// Staff security alert (lane C): repeated admin login failures, a role given to someone, a large money action.
// Sent to STAFF_ALERT_EMAILS only. Carries ids, labels and amounts, never customer data.

export const STAFF_SECURITY_TEMPLATE = "staff-security-alert"

export type StaffSecurityAlertData = {
  kind: "login_failures" | "role_escalation" | "large_money_action" | "alert_list_changed"
  title: string
  /** One short sentence of what happened. */
  detail: string
  rows: Array<[string, string]>
  adminUrl: string
}

export function renderStaffSecurityAlert(data: StaffSecurityAlertData, brand: Brand): RenderedEmail {
  const blocks: Block[] = [
    { type: "p", text: data.detail },
    { type: "rows", rows: data.rows },
    { type: "button", label: "Open the activity log", url: data.adminUrl },
    {
      type: "p",
      muted: true,
      text: "If this was not expected, change the affected password and review staff roles under Staff in the admin.",
    },
  ]
  return renderDocument(
    {
      subject: `SECURITY: ${oneLine(data.title)}`,
      preheader: oneLine(data.detail),
      heading: oneLine(data.title),
      blocks,
    },
    brand
  )
}
