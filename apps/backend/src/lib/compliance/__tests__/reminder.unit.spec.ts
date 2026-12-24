import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { fakeNotificationModule } from "../../email/__tests__/fakes"
import { loadEmailRuntimeConfig } from "../../email/config"
import type { ComplianceRow } from "../dates"
import { deliverComplianceReminder, renderComplianceReminder } from "../reminder"

const config = loadEmailRuntimeConfig({ NODE_ENV: "test", EMAIL_PROVIDER: "local", STAFF_ALERT_EMAILS: "one@example.com,two@example.com" } as never)
const row = (over: Partial<ComplianceRow> = {}): ComplianceRow => ({
  id: "cd_1", kind: "sales_tax_filing", title: "Quarterly return", due_date: "2026-10-12", notes: "do not leak this note", done: false, ...over,
})
const monday = Date.UTC(2026, 9, 19, 16, 0) // Monday 09:00 Los Angeles
const containerWith = (module: unknown) => ({
  resolve: (key: string) =>
    key === "emailLifecycle" ? { listEmailSuppressions: async () => [] }
    : key === Modules.LOCKING ? { execute: async (_k: string, job: () => Promise<unknown>) => job() }
    : key === Modules.NOTIFICATION ? module
    : key === ContainerRegistrationKeys.LOGGER ? { info() {}, warn() {}, error() {} }
    : undefined,
})

describe("weekly compliance reminder", () => {
  it("lists overdue and due soon with days, and never the notes", () => {
    const mail = renderComplianceReminder([row(), row({ id: "b", title: "Licence", kind: "licence_expiry", due_date: "2026-12-01" })], "2026-10-19", config)
    expect(mail.subject).toBe("Deadlines: 1 overdue, 1 due soon")
    expect(mail.text).toContain("7 days overdue")
    expect(mail.text).toContain("due in 43 days")
    expect(mail.text).not.toContain("do not leak")
  })

  it("sends once per recipient per week, even when the job wakes again", async () => {
    const notifications = fakeNotificationModule()
    const container = containerWith(notifications.module)
    const first = await deliverComplianceReminder(container, [row()], config, monday)
    const again = await deliverComplianceReminder(container, [row()], config, monday + 5 * 3_600_000)
    expect(first).toMatchObject({ status: "sent", due: 1, sent: 2 })
    expect(again).toMatchObject({ sent: 0, skipped: 2 })
    const nextWeek = await deliverComplianceReminder(container, [row()], config, monday + 7 * 86_400_000)
    expect(nextWeek.sent).toBe(2)
  })

  it("sends nothing when nothing is due, when all are done, or without recipients", async () => {
    const notifications = fakeNotificationModule()
    const container = containerWith(notifications.module)
    expect((await deliverComplianceReminder(container, [row({ due_date: "2027-06-01" }), row({ done: true })], config, monday)).status).toBe("nothing_due")
    const quiet = loadEmailRuntimeConfig({ NODE_ENV: "test", EMAIL_PROVIDER: "local" } as never)
    expect((await deliverComplianceReminder(container, [row()], quiet, monday)).status).toBe("no_recipients")
    expect(notifications.delivered).toHaveLength(0)
  })
})
