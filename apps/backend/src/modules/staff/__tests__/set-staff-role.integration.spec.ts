import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import knex from "knex"
import { STAFF_MODULE } from ".."
import StaffModuleService from "../service"
import StaffApiKeyRole from "../models/staff-api-key-role"
import StaffAuditEntry from "../models/staff-audit-entry"
import StaffFlag from "../models/staff-flag"
import StaffNote from "../models/staff-note"
import StaffRoleAssignment from "../models/staff-role-assignment"
import { PINNED } from "../test-support/function-pins"
import { Migration20261012010000 } from "../migrations/Migration20261012010000"
import { Migration20261013010000 } from "../migrations/Migration20261013010000"
import { Migration20261017120000 } from "../migrations/Migration20261017120000"

jest.setTimeout(60000)

// Real Medusa module (generated MikroORM create/update, real transactions) in an isolated schema of the database
// named by DB_TEMP_NAME; only the tables Medusa does not generate ("user", auth_identity) are stubbed, and the real
// migration SQL installs the triggers. Run with:
//   DB_USERNAME=... DB_PASSWORD=... DB_TEMP_NAME=rf_itest_<lane> npm run test:integration:modules -- staff/__tests__/set-staff-role
const schema = "staff_set_role_test"

async function sqlOf(migration: { prototype: { up: (this: unknown) => Promise<void> } }) {
  const statements: string[] = []
  await migration.prototype.up.call({ addSql: (sql: string) => statements.push(sql) })
  return statements
}

moduleIntegrationTestRunner<StaffModuleService>({
  dbName: process.env.DB_TEMP_NAME,
  schema,
  moduleName: STAFF_MODULE,
  moduleModels: [StaffRoleAssignment, StaffApiKeyRole, StaffAuditEntry, StaffNote, StaffFlag],
  resolve: "./src/modules/staff",
  testSuite: ({ service }) => {
    describe("setStaffRole on the real Medusa module", () => {
      let db: ReturnType<typeof knex>
      const seed = async (owner = true) => {
        await db.raw(`truncate staff_role_assignment, staff_audit_entry, staff_role_alert, "user", auth_identity cascade`)
        await db("user").insert([{ id: "user_a" }, { id: "user_b" }, { id: "user_c" }])
        await db("auth_identity").insert([{ id: "auth_a", app_metadata: { user_id: "user_a" } }, { id: "auth_b", app_metadata: { user_id: "user_b" } }])
        if (owner) await db("staff_role_assignment").insert({ id: "role_seed", user_id: "user_a", role: "owner", assigned_by: "seed" })
      }

      // The runner builds the schema before each test and clears it after, so the stubs and triggers are rebuilt per test.
      beforeEach(async () => {
        const url = `postgres://${encodeURIComponent(process.env.DB_USERNAME ?? "")}:${encodeURIComponent(process.env.DB_PASSWORD ?? "")}@${process.env.DB_HOST ?? "localhost"}:${process.env.DB_PORT ?? "5432"}/${process.env.DB_TEMP_NAME}`
        db = knex({ client: "pg", connection: url, pool: { min: 1, max: 1, afterCreate: (c: { query: (s: string, cb: (e: Error | null) => void) => void }, done: (e: Error | null, c: unknown) => void) => c.query(`set search_path to "${schema}"`, (e) => done(e, c)) } })
        await db.raw(`create table if not exists "user" (id text primary key, metadata jsonb, deleted_at timestamptz);
          create table if not exists auth_identity (id text primary key, app_metadata jsonb)`)
        for (const migration of [Migration20261012010000, Migration20261013010000, Migration20261017120000]) {
          for (const sql of await sqlOf(migration)) await db.raw(sql)
        }
      })
      afterEach(async () => { if (db) await db.destroy() })

      it("create -> assign owner -> audit row exists -> the role works", async () => {
        await seed(false)
        const result = await service.setStaffRole("user_a", "owner", null)
        expect(result).toMatchObject({ before: null, changed: true })
        expect(result.entryId).toMatch(/^stfaud_/)
        const audit = await service.listStaffAuditEntries({ id: result.entryId as string })
        expect(audit).toHaveLength(1)
        expect(audit[0]).toMatchObject({ action: "staff.role_changed", target_id: "user_a" })
        const [assignment] = await service.listStaffRoleAssignments({ user_id: "user_a" })
        expect(assignment.role).toBe("owner")
      })

      it("update and removal write their own audit rows", async () => {
        await seed()
        await service.setStaffRole("user_b", "owner", "user_a")
        const demoted = await service.setStaffRole("user_b", "support", "user_a")
        expect(demoted).toMatchObject({ before: "owner", changed: true })
        expect(demoted.entryId).toMatch(/^stfaud_/)
        const removed = await service.setStaffRole("user_b", null, "user_a")
        expect(removed).toMatchObject({ before: "support", changed: true })
        expect(removed.entryId).toMatch(/^stfaud_/)
        expect(await service.setStaffRole("user_b", null, "user_a")).toMatchObject({ changed: false, entryId: null })
      })

      it("installs function bodies whose pg_proc.prosrc matches the pinned hashes, and the repair is idempotent", async () => {
        const installed = async () => Object.fromEntries((await db.raw(
          `select p.proname, md5(p.prosrc) as hash from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = ? and p.proname = any(?) order by 1`, [schema, Object.keys(PINNED)])).rows.map((r: { proname: string; hash: string }) => [r.proname, r.hash]))
        expect(await installed()).toEqual(PINNED)
        for (const sql of await sqlOf(Migration20261017120000)) await db.raw(sql)
        expect(await installed()).toEqual(PINNED)
      })

      it("keeps the last owner", async () => {
        await seed()
        await expect(service.setStaffRole("user_a", "support", null)).rejects.toThrow(/Keep at least one owner/)
      })

      it("shows the root cause: the generated create alone leaves the audit setting unset until the flush", async () => {
        await seed()
        const seen: Array<string | null> = []
        const service_ = service as unknown as { baseRepository_: { transaction: (a: (m: { execute: (s: string) => Promise<Array<{ id: string | null }>>; flush: () => Promise<void> }) => Promise<void>) => Promise<void> } }
        await service_.baseRepository_.transaction(async (manager) => {
          await service.createStaffRoleAssignments({ user_id: "user_c", role: "support", assigned_by: "script" }, { transactionManager: manager } as never)
          const read = async () => (await manager.execute("select current_setting('rapidfire.staff_role_entry', true) as id"))[0].id
          seen.push(await read())
          await manager.flush()
          seen.push(await read())
        })
        expect(seen[1]).toMatch(/^stfaud_/)
        expect(seen[0] || null).toBeNull()
      })
    })
  },
})
