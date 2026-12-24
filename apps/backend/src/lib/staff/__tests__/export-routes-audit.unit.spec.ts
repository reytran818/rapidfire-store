import { GET as commissions } from "../../../api/admin/affiliates/export/commissions.csv/route"
import { GET as payouts } from "../../../api/admin/affiliates/export/payouts.csv/route"
import { GET as payments } from "../../../api/admin/reports/payments.csv/route"

jest.mock("../../affiliate/service", () => ({
  affiliateService: () => ({ listAffiliates: async () => [], listAffiliatePayouts: async () => [] }),
}))
jest.mock("../../affiliate/views", () => ({ allReferrals: async () => [], referralView: (r: unknown) => r, payoutView: (p: unknown) => p }))
jest.mock("../../reports/payments", () => ({
  loadPaymentRows: async () => [],
  loadPaymentsCsv: async () => "header\nrow1\nrow2\n",
  PaymentRangeTooLargeError: class extends Error {},
}))
jest.mock("../../reports/facts", () => ({ loadOrderFactsFresh: async () => [] }))
jest.mock("../../inventory/settle", () => ({ dbOf: () => ({}) }))

function setup(failAudit = false) {
  const entries: Array<Record<string, unknown>> = []
  const sent: string[] = []
  const scope = {
    resolve: (key: string) => {
      if (key === "staff") {
        return { createStaffAuditEntries: async (row: Record<string, unknown>) => { if (failAudit) throw new Error("db down"); entries.push(row); return { id: "audit_test" } } }
      }
      return { info: jest.fn(), error: jest.fn() }
    },
  }
  const req = { scope, query: {}, headers: {}, socket: { remoteAddress: "192.0.2.50" }, method: "GET", auth_context: { actor_id: "user_test", actor_type: "user" } }
  const res = { setHeader: jest.fn(), send: (b: string) => { sent.push(b) } }
  return { req, res, entries, sent }
}

const cases: Array<[string, (req: never, res: never) => Promise<unknown>, string, string]> = [
  ["affiliate commissions", commissions as never, "export.affiliate-commissions", "/admin/affiliates/export/commissions.csv"],
  ["affiliate payouts", payouts as never, "export.affiliate-payouts", "/admin/affiliates/export/payouts.csv"],
  ["payments", payments as never, "export.payments", "/admin/reports/payments.csv"],
]

describe.each(cases)("%s CSV", (_name, handler, action, path) => {
  it("writes an activity-log row before sending", async () => {
    const { req, res, entries, sent } = setup()
    await handler(req as never, res as never)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ action, outcome: "ok", actor_id: "user_test", target_type: "export", path })
    expect(sent).toHaveLength(1)
  })
  it("sends nothing when the row cannot be recorded", async () => {
    const { req, res, sent } = setup(true)
    await expect(handler(req as never, res as never)).rejects.toThrow("could not record the export")
    expect(sent).toHaveLength(0)
  })
})
