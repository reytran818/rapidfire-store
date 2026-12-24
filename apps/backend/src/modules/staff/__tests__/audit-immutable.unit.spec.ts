import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { auditCsv } from "../../../lib/staff/csv"
import StaffModuleService from "../service"

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === "__tests__" || name === "node_modules" ? [] : sources(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

describe("the staff activity log is append-only", () => {
  it("the service refuses update, delete, soft delete and restore", async () => {
    const service = new (StaffModuleService as unknown as new (c: unknown, o?: unknown) => Record<string, () => Promise<unknown>>)(
      {},
      undefined
    )
    for (const method of ["updateStaffAuditEntries", "deleteStaffAuditEntries", "softDeleteStaffAuditEntries", "restoreStaffAuditEntries"]) {
      await expect(service[method]()).rejects.toThrow(/append-only/)
    }
  })

  it("no application code updates, deletes or restores an activity-log entry", () => {
    const root = join(__dirname, "..", "..", "..")
    const offenders = sources(root).filter((file) => {
      if (file.endsWith(join("modules", "staff", "service.ts"))) return false
      // the retention script is the one deliberate exception, and it works through the database's purge switch
      if (file.endsWith(join("scripts", "purge-audit-log.ts"))) return false
      return /(update|delete|softDelete|restore)StaffAuditEntr|update\s+"?staff_audit_entry|delete\s+from\s+"?staff_audit_entry/i.test(
        readFileSync(file, "utf8")
      )
    })
    expect(offenders).toEqual([])
  })

  it("the database refuses UPDATE and DELETE, except inside the retention script's purge switch", () => {
    const sql = readFileSync(join(__dirname, "..", "migrations", "Migration20261011051000.ts"), "utf8")
    expect(sql).toMatch(/before update or delete on "staff_audit_entry"/)
    expect(sql).toMatch(/rapidfire\.audit_purge/)
    expect(sql).toMatch(/tg_op = 'DELETE'/)
    const script = readFileSync(join(__dirname, "..", "..", "..", "scripts", "purge-audit-log.ts"), "utf8")
    expect(script).toMatch(/--confirm/)
    expect(script).toMatch(/rapidfire\.audit_purge/)
  })
})

describe("activity-log CSV export", () => {
  it("guards every cell against spreadsheet formulas and quotes the rest", () => {
    const csv = auditCsv([
      {
        created_at: "2026-10-11T00:00:00.000Z",
        actor_id: "user_1",
        actor_role: "manager",
        action: "=HYPERLINK(\"http://evil\")",
        outcome: "ok",
        target_type: "order",
        target_id: "+order_1",
        summary: "@SUM(A1)",
        amount: 12.5,
        status_code: 200,
        ip_digest: "abc",
      },
    ])
    expect(csv).toContain("\"'=HYPERLINK")
    expect(csv).toContain("\"'@SUM(A1)\"")
    expect(csv).toContain("\"order:+order_1\"")
    expect(csv.split("\r\n")[0]).toContain("When (UTC)")
    for (const line of csv.trim().split("\r\n")) {
      for (const cell of line.match(/"([^"]|"")*"/g) ?? []) {
        expect(cell.slice(1)).not.toMatch(/^[=+\-@]/)
      }
    }
  })
})
