import { createHash } from "node:crypto"
import { STAFF_FUNCTIONS_SQL } from "../migrations/Migration20261017120000"
import { Migration20261205090000 } from "../migrations/Migration20261205090000"
import { PINNED } from "../test-support/function-pins"

// No database: what the pending-owner migration installs and what its down() restores.
const md5 = (text: string) => createHash("md5").update(text).digest("hex")
const countBody = (sql: string) => /function staff_live_owner_count\(\)[^$]*\$\$([\s\S]*?)\$\$/.exec(sql)?.[1]
const statements = async (direction: "up" | "down") => {
  const out: string[] = []
  await Migration20261205090000.prototype[direction].call({ addSql: (sql: string) => out.push(sql) } as never)
  return out
}

describe("Migration20261205090000: pending accounts are not live owners", () => {
  it("adds exactly the open-pending exclusion to the owner count", async () => {
    const up = (await statements("up")).join("\n")
    const previous = countBody(STAFF_FUNCTIONS_SQL)!
    const next = countBody(up)!
    expect(next).toContain("not exists (select 1 from staff_pending_account p where p.user_id = u.id and p.completed_at is null)")
    expect(next.replace(/\n\s*and not exists \(select 1 from staff_pending_account[^\n]*/, "")).toBe(previous)
  })

  it("puts the owner-preservation triggers (mutex and deferred commit check) on staff_pending_account", async () => {
    const up = (await statements("up")).join("\n").replace(/\s+/g, " ")
    expect(up).toContain("drop trigger if exists staff_pending_account_mutex on staff_pending_account;")
    expect(up).toContain("create trigger staff_owner_mutex before insert or update or delete on staff_pending_account for each statement execute function staff_enforce_live_owner();")
    expect(up).toContain("create constraint trigger staff_owner_commit after insert or update or delete on staff_pending_account deferrable initially deferred for each row execute function staff_enforce_live_owner();")
  })

  it("fails fast on locks first, in both directions", async () => {
    for (const direction of ["up", "down"] as const) {
      expect((await statements(direction))[0]).toMatch(/^set local lock_timeout = '\d+s';$/)
    }
  })

  it("down restores the pinned previous body and the plain mutex trigger", async () => {
    const down = (await statements("down")).join("\n")
    expect(md5(countBody(down)!)).toBe(PINNED.staff_live_owner_count)
    const flat = down.replace(/\s+/g, " ")
    expect(flat).toContain("drop trigger if exists staff_owner_commit on staff_pending_account;")
    expect(flat).toContain("drop trigger if exists staff_owner_mutex on staff_pending_account;")
    expect(flat).toContain("create trigger staff_pending_account_mutex before insert or update or delete on staff_pending_account for each statement execute function staff_pending_account_mutex();")
  })
})
