import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { DEFAULT_SETTINGS } from "../service"

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === "__tests__" || name === "node_modules" ? [] : sources(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

describe("the commission ledger is append-only", () => {
  it("no code updates, deletes or soft-deletes an affiliate_ledger_entry", () => {
    const root = join(__dirname, "..", "..", "..")
    const offenders = sources(root).filter((file) =>
      /(update|delete|softDelete|restore)AffiliateLedgerEntr|affiliate_ledger_entry\s+set|delete\s+from\s+"?affiliate_ledger_entry/i.test(
        readFileSync(file, "utf8")
      )
    )
    expect(offenders).toEqual([])
  })

  it("the database refuses UPDATE and DELETE (hand-written migration)", () => {
    const sql = readFileSync(join(__dirname, "..", "migrations", "Migration20261011040000.ts"), "utf8")
    expect(sql).toMatch(/before update or delete on "affiliate_ledger_entry"/)
  })
})

describe("program defaults", () => {
  it("is off until the owner confirms (DECISIONS.md)", () => {
    expect(DEFAULT_SETTINGS.program_enabled).toBe(false)
    expect(DEFAULT_SETTINGS.accept_applications).toBe(false)
  })
})
