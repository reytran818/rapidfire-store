import { logExport } from "../../../api/admin/exports/helpers"
import { ipDigest } from "../../client-ip"

function setup(headers: Record<string, string> = {}, remoteAddress = "192.0.2.50") {
  const entries: Array<Record<string, unknown>> = []
  const info = jest.fn()
  const scope = { resolve: (key: string) => {
    if (key === "staff") return { createStaffAuditEntries: async (row: Record<string, unknown>) => { entries.push(row); return { id: "audit_test" } } }
    return { info, error: jest.fn() }
  } }
  const req = { scope, headers, socket: { remoteAddress }, originalUrl: "/admin/exports/customers?confirm_pii=true", method: "GET", auth_context: { actor_id: "user_test", actor_type: "user" } }
  return { req, entries, info }
}

it.each(["customers", "orders", "audience"])("records an activity-log row for the %s export", async (kind) => {
  const { req, entries } = setup()
  await logExport(req as never, kind, 42)
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({
    action: `export.${kind}`,
    outcome: "ok",
    actor_id: "user_test",
    target_type: "export",
    target_id: kind,
    summary: "rows=42",
    ip_digest: ipDigest("192.0.2.50"),
  })
  expect(JSON.stringify(entries[0])).not.toMatch(/@|email/)
})

it("refuses the export when the audit row cannot be written", async () => {
  const { req } = setup()
  ;(req.scope as { resolve: (k: string) => unknown }).resolve = () => ({ info: jest.fn(), error: jest.fn(), createStaffAuditEntries: async () => { throw new Error("db down") } })
  await expect(logExport(req as never, "orders", 1)).rejects.toThrow("could not record the export; try again")
})
