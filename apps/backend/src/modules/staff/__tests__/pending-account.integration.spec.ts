import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import knex from "knex"
import { STAFF_MODULE } from ".."
import StaffModuleService from "../service"
import StaffApiKeyRole from "../models/staff-api-key-role"
import StaffAuditEntry from "../models/staff-audit-entry"
import StaffFlag from "../models/staff-flag"
import StaffNote from "../models/staff-note"
import StaffRoleAssignment from "../models/staff-role-assignment"
import { withStaffAuthorization } from "../authorization"
import { roleOf } from "../../../lib/staff/role-lookup"
import { Migration20261012010000 } from "../migrations/Migration20261012010000"
import { Migration20261013010000 } from "../migrations/Migration20261013010000"
import { Migration20261015235000 } from "../migrations/Migration20261015235000"
import { Migration20261017120000 } from "../migrations/Migration20261017120000"
import { Migration20261204130000 } from "../migrations/Migration20261204130000"
import { Migration20261205090000 } from "../migrations/Migration20261205090000"

jest.setTimeout(60000)

// Review staff-access-owner-2: invite acceptance state in the staff module's own table, on the real Medusa module and
// real PostgreSQL (isolated schema of the database named by DB_TEMP_NAME; only "user", auth_identity and api_key are
// stubbed). Run with:
//   DB_USERNAME=... DB_PASSWORD=... DB_TEMP_NAME=rf_itest_<lane> npm run test:integration:modules -- staff/__tests__/pending-account
// Medusa's schema generator writes unqualified index statements, so the throwaway database needs
//   alter database <db> set search_path = staff_pending_account_test, public
const schema = "staff_pending_account_test"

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
    describe("staff_pending_account on the real module", () => {
      let db: ReturnType<typeof knex>
      const asCaller = <T>(id: string, run: () => Promise<T>) => withStaffAuthorization({ actorId: id, actorType: "user", permissions: [] }, run)
      // Any guarded staff write runs transaction authorization first; a refused caller changes nothing.
      const callerWrite = (id: string) => asCaller(id, () => service.setStaffRole("user_target", "support", id))

      beforeEach(async () => {
        const url = `postgres://${encodeURIComponent(process.env.DB_USERNAME ?? "")}:${encodeURIComponent(process.env.DB_PASSWORD ?? "")}@${process.env.DB_HOST ?? "localhost"}:${process.env.DB_PORT ?? "5432"}/${process.env.DB_TEMP_NAME}`
        db = knex({ client: "pg", connection: url, pool: { min: 1, max: 1, afterCreate: (c: { query: (s: string, cb: (e: Error | null) => void) => void }, done: (e: Error | null, c: unknown) => void) => c.query(`set search_path to "${schema}"`, (e) => done(e, c)) } })
        await db.raw(`create table if not exists "user" (id text primary key, metadata jsonb, deleted_at timestamptz);
          create table if not exists auth_identity (id text primary key, app_metadata jsonb);
          create table if not exists api_key (id text primary key, type text, revoked_at timestamptz, deleted_at timestamptz)`)
        for (const migration of [Migration20261012010000, Migration20261013010000, Migration20261015235000, Migration20261017120000, Migration20261204130000, Migration20261205090000]) {
          for (const sql of await sqlOf(migration)) await db.raw(sql)
        }
        await db.raw(`truncate staff_role_assignment, staff_audit_entry, staff_pending_account, "user", auth_identity cascade`)
        await db("user").insert([{ id: "user_owner" }, { id: "user_manager" }, { id: "user_new", metadata: { staff_invite_pending: null } }, { id: "user_target" }])
        await db("auth_identity").insert([{ id: "auth_owner", app_metadata: { user_id: "user_owner" } }, { id: "auth_manager", app_metadata: { user_id: "user_manager" } }, { id: "auth_new", app_metadata: { user_id: "user_new" } }])
        await db("staff_role_assignment").insert([
          { id: "role_owner", user_id: "user_owner", role: "owner", assigned_by: "seed" },
          { id: "role_manager", user_id: "user_manager", role: "manager", assigned_by: "seed" },
        ])
      })
      afterEach(async () => { if (db) await db.destroy() })

      const generation = async () => Number((await db.raw("select generation from staff_owner_guard")).rows[0].generation)

      it("a pending account is refused by transaction authorization, even for a write that needs no permission", async () => {
        await service.openPendingStaffAccount("user_new", "invite_1")
        expect(await service.pendingStaffAccount("user_new")).toBe("pending")
        await expect(callerWrite("user_new")).rejects.toMatchObject({ type: "unauthorized" })
        expect((await db("staff_role_assignment").where({ user_id: "user_target" })).length).toBe(0)
        // A metadata value is not the state: the forged key above changes nothing either way.
        await db("user").where({ id: "user_new" }).update({ metadata: {} })
        await expect(callerWrite("user_new")).rejects.toMatchObject({ type: "unauthorized" })
      })

      it("completion commits with the role; the account then passes authorization", async () => {
        await service.openPendingStaffAccount("user_new", "invite_1")
        const change = await service.completeStaffInviteAcceptance("user_new", "catalog", { id: "user_manager", type: "user" })
        expect(change).toMatchObject({ before: null, changed: true })
        expect(await service.pendingStaffAccount("user_new")).toBe("completed")
        expect((await db("staff_role_assignment").where({ user_id: "user_new" }))[0].role).toBe("catalog")
        // Self-edit style check (no permission) passes once completed.
        await expect(asCaller("user_new", () => service.staffActorRole({ id: "user_new", type: "user" }))).resolves.toBe("catalog")
      })

      it("completion that is not pending gives nothing (role and mark are one transaction)", async () => {
        await expect(service.completeStaffInviteAcceptance("user_new", "catalog", { id: "user_manager", type: "user" })).rejects.toBeTruthy()
        expect((await db("staff_role_assignment").where({ user_id: "user_new" })).length).toBe(0)
      })

      it("a refused inviter gives nothing and the account stays pending", async () => {
        await service.openPendingStaffAccount("user_new", "invite_1")
        await db("staff_role_assignment").where({ user_id: "user_manager" }).update({ role: "support" })
        await expect(service.completeStaffInviteAcceptance("user_new", "catalog", { id: "user_manager", type: "user" })).rejects.toMatchObject({ type: "forbidden" })
        expect(await service.pendingStaffAccount("user_new")).toBe("pending")
        expect((await db("staff_role_assignment").where({ user_id: "user_new" })).length).toBe(0)
      })

      it("reopen refuses again; settle removes only completed rows or rows whose user is gone", async () => {
        await service.openPendingStaffAccount("user_new", "invite_1")
        await service.completeStaffInviteAcceptance("user_new", "catalog", { id: "user_manager", type: "user" })
        await service.reopenPendingStaffAccount("user_new", "invite_1")
        expect(await service.pendingStaffAccount("user_new")).toBe("pending")
        await service.settlePendingStaffAccount("user_new")
        expect(await service.pendingStaffAccount("user_new")).toBe("pending")
        await expect(callerWrite("user_new")).rejects.toMatchObject({ type: "unauthorized" })
        await db("user").where({ id: "user_new" }).update({ deleted_at: new Date() })
        await service.settlePendingStaffAccount("user_new")
        expect(await service.pendingStaffAccount("user_new")).toBeNull()
        // A row for a user id that never existed (acceptance failed before the user was created) is removed too.
        await service.openPendingStaffAccount("user_never", "invite_2")
        await service.settlePendingStaffAccount("user_never")
        expect(await service.pendingStaffAccount("user_never")).toBeNull()
      })

      it("a completed row is housekeeping only: after the role is removed the account is ordinary unassigned", async () => {
        await service.openPendingStaffAccount("user_new", "invite_1")
        await service.completeStaffInviteAcceptance("user_new", "catalog", { id: "user_manager", type: "user" })
        await service.setStaffRole("user_new", null, "user_owner")
        await expect(asCaller("user_new", () => service.staffActorRole({ id: "user_new", type: "user" }))).resolves.toBeNull()
        await service.settlePendingStaffAccount("user_new")
        expect(await service.pendingStaffAccount("user_new")).toBeNull()
      })

      // Review staff-access-owner-4 (high): the request lookup reads liveness, acceptance state and role in ONE statement.
      it("staffAccessSnapshot and roleOf follow every committed rollback state; an in-flight state change is never mixed", async () => {
        const scope = { resolve: () => service }
        const lookup = () => roleOf(scope as never, "user_new").then((role) => ({ role }), (error) => ({ type: error.type }))
        await service.openPendingStaffAccount("user_new", "invite_1")
        expect(await service.staffAccessSnapshot("user_new")).toEqual({ live: true, deactivated: false, invite: "pending", role: null })
        expect(await lookup()).toEqual({ type: "unauthorized" })
        await service.completeStaffInviteAcceptance("user_new", "catalog", { id: "user_manager", type: "user" })
        expect(await service.staffAccessSnapshot("user_new")).toEqual({ live: true, deactivated: false, invite: "completed", role: "catalog" })
        // Another connection runs the rollback's first transaction (reopen) but has not committed: the lookup sees the
        // whole committed state (completed + catalog), not a mix.
        const other = await db.transaction()
        await other.raw("update staff_pending_account set completed_at = null where user_id = 'user_new'")
        await other.raw("update staff_role_assignment set deleted_at = now() where user_id = 'user_new'")
        // The settle a completed lookup runs must not wait on the uncommitted rollback: read the snapshot only.
        expect(await service.staffAccessSnapshot("user_new")).toEqual({ live: true, deactivated: false, invite: "completed", role: "catalog" })
        await other.commit()
        expect(await service.staffAccessSnapshot("user_new")).toEqual({ live: true, deactivated: false, invite: "pending", role: null })
        expect(await lookup()).toEqual({ type: "unauthorized" })
        // Reopened but the role withdrawal failed: still refused, whatever role it holds.
        await db("staff_role_assignment").where({ user_id: "user_new" }).update({ deleted_at: null })
        expect(await lookup()).toEqual({ type: "unauthorized" })
        await db("user").where({ id: "user_new" }).update({ metadata: { status: "DEACTIVATED" } })
        await db("staff_pending_account").where({ user_id: "user_new" }).update({ completed_at: new Date() })
        expect(await lookup()).toEqual({ type: "unauthorized" })
        await db("user").where({ id: "user_new" }).update({ metadata: {} })
        expect(await lookup()).toEqual({ role: "catalog" })
        await db("user").where({ id: "user_new" }).update({ deleted_at: new Date() })
        expect(await service.staffAccessSnapshot("user_new")).toEqual({ live: false, deactivated: false, invite: null, role: null })
        expect(await lookup()).toEqual({ type: "unauthorized" })
        expect(await service.staffAccessSnapshot("user_missing")).toMatchObject({ live: false })
      })

      it("every write to the table takes the owner-guard row, serialising with transaction authorization", async () => {
        const before = await generation()
        await service.openPendingStaffAccount("user_new", "invite_1")
        expect(await generation()).toBeGreaterThan(before)
      })
    })
  },
})
