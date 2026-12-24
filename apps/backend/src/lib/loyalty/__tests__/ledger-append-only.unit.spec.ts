import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

// The rewards ledger is history: code appends entries and never edits or removes one. (There is no database trigger,
// unlike the affiliate ledger, because the legacy import script deliberately rebuilds its opening-balance rows; it is
// the one allowed exception and is listed here.)
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === "__tests__" || name === "node_modules" ? [] : sources(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

const SRC = join(__dirname, "..", "..", "..")
const ALLOWED_DELETE = new Set(["scripts/import-convex-customers.ts"])

describe("the rewards ledger is append-only", () => {
  it("no code updates, soft-deletes or restores a loyalty_ledger_entry", () => {
    const offenders = sources(SRC).filter((file) =>
      /(update|softDelete|restore)LoyaltyLedgerEntr|loyalty_ledger_entry\s+set\b/i.test(readFileSync(file, "utf8"))
    )
    expect(offenders.map((f) => relative(SRC, f))).toEqual([])
  })

  it("only the legacy import deletes ledger entries", () => {
    const offenders = sources(SRC)
      .filter((file) => /deleteLoyaltyLedgerEntr|delete\s+from\s+"?loyalty_ledger_entry/i.test(readFileSync(file, "utf8")))
      .map((f) => relative(SRC, f))
      .filter((f) => !ALLOWED_DELETE.has(f))
    expect(offenders).toEqual([])
  })
})
