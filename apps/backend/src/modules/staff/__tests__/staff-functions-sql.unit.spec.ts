import { createHash } from "node:crypto"
import { Migration20261012010000 } from "../migrations/Migration20261012010000"
import { Migration20261017120000, STAFF_FUNCTIONS_SQL, STAFF_TRIGGERS_SQL } from "../migrations/Migration20261017120000"
import { PINNED } from "../test-support/function-pins"

// No database: the shipped SQL of the original migration and of the repair migration must stay equal, so a later
// edit to one cannot silently leave the other (and any database that ran only one) with a different function body.
// The same bodies are pinned by md5 of the text PostgreSQL stores in pg_proc.prosrc (recorded from a migrated
// database), so changing a body is a deliberate edit of this test as well as of both migrations.
const NAMES = ["staff_live_owner_count", "staff_enforce_live_owner", "staff_record_role_change", "staff_audit_role_assignment"]

async function originalSql() {
  const statements: string[] = []
  await Migration20261012010000.prototype.up.call({ addSql: (sql: string) => statements.push(sql) } as never)
  return statements.join("\n")
}

function functionsOf(sql: string) {
  const found: Record<string, { header: string; body: string }> = {}
  const pattern = /create (?:or replace )?function (\w+)\(([^)]*)\)([^$]*)\$\$([\s\S]*?)\$\$/g
  for (const match of sql.matchAll(pattern)) {
    found[match[1]] = { header: `${match[2]}|${match[3].replace(/\s+/g, " ").trim()}`, body: match[4] }
  }
  return found
}

function triggersOf(sql: string) {
  return [...sql.matchAll(/create (?:constraint )?trigger[\s\S]*?;/g)].map((m) => m[0].replace(/\s+/g, " ").trim()).sort()
}

const md5 = (text: string) => createHash("md5").update(text).digest("hex")

describe("staff trigger function SQL", () => {
  it("defines the four functions in both migrations with identical signatures, settings and bodies", async () => {
    const original = functionsOf(await originalSql())
    const repair = functionsOf(STAFF_FUNCTIONS_SQL)
    expect(Object.keys(repair).sort()).toEqual([...NAMES].sort())
    for (const name of NAMES) {
      expect(original[name]).toBeDefined()
      expect(repair[name]).toEqual(original[name])
    }
  })

  it("creates the same triggers", async () => {
    const original = triggersOf(await originalSql())
    expect(original.length).toBe(7)
    expect(triggersOf(STAFF_TRIGGERS_SQL)).toEqual(original)
  })

  it("is idempotent: functions are create or replace and every trigger is dropped first", () => {
    expect(STAFF_FUNCTIONS_SQL.match(/create function/g)).toBeNull()
    expect(STAFF_FUNCTIONS_SQL.match(/create or replace function/g)).toHaveLength(NAMES.length)
    const created = triggersOf(STAFF_TRIGGERS_SQL).length
    expect(STAFF_TRIGGERS_SQL.match(/drop trigger if exists/g)).toHaveLength(created)
  })

  it("keeps the audit function recording the row and the setting the service reads", () => {
    const { staff_record_role_change: record } = functionsOf(STAFF_FUNCTIONS_SQL)
    expect(record.body).toContain("insert into staff_audit_entry")
    expect(record.body).toContain("set_config('rapidfire.staff_role_entry', entry, true)")
  })

  it("pins the bodies to the text PostgreSQL stores", () => {
    const repair = functionsOf(STAFF_FUNCTIONS_SQL)
    expect(Object.fromEntries(NAMES.map((name) => [name, md5(repair[name].body)]))).toEqual(PINNED)
  })
})

describe("repair migration lock behaviour", () => {
  it("sets a transaction-local lock_timeout before any DDL, so it fails fast instead of queueing on user/auth_identity", async () => {
    const statements: string[] = []
    await Migration20261017120000.prototype.up.call({ addSql: (sql: string) => statements.push(sql) })
    expect(statements[0]).toMatch(/^set local lock_timeout = '\d+s';$/)
    expect(statements.slice(1).join("\n")).not.toMatch(/lock_timeout/)
    expect(statements.length).toBeGreaterThan(1)
  })
})
