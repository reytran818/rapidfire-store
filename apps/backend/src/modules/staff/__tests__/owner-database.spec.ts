import { validateStaffTestDatabase } from "./fixtures/database-safety"
import { Migration20261013010000 } from "../migrations/Migration20261013010000"
import { Migration20261012010000 } from "../migrations/Migration20261012010000"
import { Migration20261204130000 } from "../migrations/Migration20261204130000"
import { Migration20261205090000 } from "../migrations/Migration20261205090000"
import knex from "knex"
import { POST as grantRole } from "../../../api/admin/staff/roles/[userId]/route"
import assignStaffRole from "../../../scripts/assign-staff-role"
import { randomUUID } from "node:crypto"
import StaffModuleService from "../service"
import { withStaffAuthorization } from "../authorization"

// Exercise PostgreSQL itself with independent connections. All tables and functions are in a temporary
// schema in the lane database, which is removed even on failure. No staff or customer rows are read.
const databaseUrl = process.env.DATABASE_URL
const dbTests = process.env.STAFF_DATABASE_TESTS === "1" ? describe : describe.skip
const schema = `staff_guard_test_${process.pid}`
let db: ReturnType<typeof knex>

async function owners(connection = db) {
  const result = await connection.raw(`select count(*)::int as count from staff_role_assignment r join "user" u on u.id = r.user_id where r.role = 'owner' and r.deleted_at is null and u.deleted_at is null and u.metadata->>'status' is distinct from 'DEACTIVATED' and exists (select 1 from auth_identity a where a.app_metadata->>'user_id' = u.id) and not exists (select 1 from staff_pending_account p where p.user_id = u.id and p.completed_at is null)`)
  return result.rows[0].count
}

const exits = {
  deletion: `update "user" set deleted_at = now() where id = ?`,
  demotion: `update staff_role_assignment set role = 'support' where user_id = ?`,
  deactivation: `update "user" set metadata = '{"status":"DEACTIVATED"}' where id = ?`,
  "creation compensation": `delete from "user" where id = ?`,
  "identity compensation": `update auth_identity set app_metadata = '{}' where app_metadata->>'user_id' = ?`,
  "identity deletion": `delete from auth_identity where app_metadata->>'user_id' = ?`,
  "role removal": `delete from staff_role_assignment where user_id = ?`,
  "role replacement": `update staff_role_assignment set user_id = 'unbound' where user_id = ?`,
}

// Keep the actual service methods and Medusa transaction decorators. Replace only the generated
// entity persistence with the same SQL tables so these tests also verify transaction/context wiring.
function staffModule() {
  type Adapter = { connection: typeof db; flush: () => Promise<void>; execute: (sql: string, args?: unknown[]) => Promise<Array<Record<string, unknown>>> }
  const adapter = (connection: typeof db): Adapter => ({ connection, flush: async () => undefined, execute: async (sql, args = []) => (await connection.raw(sql, args as never)).rows })
  const service = new (StaffModuleService as unknown as new (container: object) => StaffModuleService)({})
  const connectionOf = (context: { transactionManager: Adapter }) => context.transactionManager.connection
  Object.assign(service, {
    baseRepository_: { getFreshManager: () => adapter(db), transaction: (action: (manager: Adapter) => Promise<unknown>) => db.transaction((tx) => action(adapter(tx))) },
    pendingStaffAccount: async () => null, listStaffRoleAssignments: (filter: object, _config: unknown, context: { transactionManager: Adapter }) => connectionOf(context)("staff_role_assignment").where(filter).whereNull("deleted_at"),
    createStaffRoleAssignments: (row: object, context: { transactionManager: Adapter }) => connectionOf(context)("staff_role_assignment").insert({ id: randomUUID(), ...row }),
    updateStaffRoleAssignments: (row: { id: string; role: string; assigned_by: string }, context: { transactionManager: Adapter }) => connectionOf(context)("staff_role_assignment").where({ id: row.id }).update(row),
    deleteStaffRoleAssignments: (id: string, context: { transactionManager: Adapter }) => connectionOf(context)("staff_role_assignment").where({ id }).delete(),
  })
  return service
}

// Lease loss is explicit: A's Redis callback is paused after its count, the lease expires, B runs to
// completion independently, then A resumes with its stale answer. There is no in-memory lock queue.
dbTests("database owner enforcement after application lease loss", () => {
  beforeAll(async () => {
    if (!databaseUrl) throw new Error("A lane database is required")
    validateStaffTestDatabase(databaseUrl, process.env.STAFF_TEST_DATABASE_NAME, schema)
    db = knex({ client: "pg", connection: databaseUrl, pool: { min: 0, max: 3, afterCreate: (connection: { query: (sql: string, callback: (error: Error | null) => void) => void }, done: (error: Error | null, connection: unknown) => void) => connection.query(`set search_path to "${schema}"`, (error) => done(error, connection)) } })
    await db.raw(`create schema "${schema}"`)
    await db.raw(`create table "user" (id text primary key, metadata jsonb, deleted_at timestamptz);
      create table auth_identity (id text primary key, app_metadata jsonb);
      create table staff_role_assignment (id text primary key, user_id text, role text, assigned_by text, deleted_at timestamptz);
      create table staff_audit_entry (id text primary key, actor_id text, actor_role text, action text, outcome text, source text, target_type text, target_id text, summary text, changes jsonb, created_at timestamptz default now(), updated_at timestamptz default now());`)
    {
      const statements: string[] = []
      await Migration20261012010000.prototype.up.call({ addSql: (sql: string) => statements.push(sql) })
      await Migration20261013010000.prototype.up.call({ addSql: (sql: string) => statements.push(sql) })
      await Migration20261204130000.prototype.up.call({ addSql: (sql: string) => statements.push(sql) })
      await Migration20261205090000.prototype.up.call({ addSql: (sql: string) => statements.push(sql) })
      for (const sql of statements) await db.raw(sql)
    }
  })
  beforeEach(async () => {
    await db.transaction(async (tx) => {
      await tx.raw(`truncate "user", auth_identity, staff_role_assignment, staff_audit_entry, staff_role_alert, staff_role_alert_attempt, staff_pending_account cascade`)
      await tx("user").insert([{ id: "owner_a" }, { id: "owner_b" }])
      await tx("auth_identity").insert([{ id: "auth_a", app_metadata: { user_id: "owner_a" } }, { id: "auth_b", app_metadata: { user_id: "owner_b" } }])
      await tx("staff_role_assignment").insert([{ id: "role_a", user_id: "owner_a", role: "owner" }, { id: "role_b", user_id: "owner_b", role: "owner" }])
    })
  })
  afterAll(async () => {
    if (db) { await db.raw(`drop schema if exists "${schema}" cascade`); await db.destroy() }
  })

  it.each(Object.entries(exits))("rejects stale %s after the lease expires", async (_kind, sql) => {
    expect(await owners()).toBe(2) // A counts B, then pauses and loses its lease.
    await db.raw(exits.deletion, ["owner_b"]) // B obtains a new application lease and exits.
    await expect(db.raw(sql, ["owner_a"])).rejects.toThrow(/Keep at least one owner/)
    expect(await owners()).toBe(1)
  })

  it.each(["read committed", "repeatable read"])("serializes independent %s transactions through commit", async (isolation) => {
    const a = await db.transaction()
    const b = await db.transaction()
    try {
      await a.raw(`set transaction isolation level ${isolation}`)
      await b.raw(`set transaction isolation level ${isolation}`)
      await owners(a)
      await owners(b)
      await a.raw(exits.deletion, ["owner_a"])
      const second = b.raw(exits.demotion, ["owner_b"]).then(async () => { await b.commit(); await b.executionPromise }).then(() => null, (error) => error)
      await a.commit()
      expect(await second).toBeInstanceOf(Error)
      expect(await owners()).toBe(1)
    } finally { await a.rollback(); await b.rollback() }
  })

  it("allows an atomic owner replacement but refuses a zero-owner commit", async () => {
    await db.raw(exits.deletion, ["owner_b"])
    await expect(db.transaction(async (tx) => { await tx.raw(exits.demotion, ["owner_a"]) })).rejects.toThrow(/Keep at least one owner/)
    await db.transaction(async (tx) => {
      await tx.raw(exits.demotion, ["owner_a"])
        await tx("user").where({ id: "owner_b" }).update({ deleted_at: null })
    })
    expect(await owners()).toBe(1)
  })

  it.each(["owner", "manager"])("atomically audits and queues a %s grant and rolls both back on failure", async (role) => {
    const before = await db("staff_audit_entry").count<{ count: string }[]>("*")
    await db("staff_role_assignment").where({ user_id: "owner_b" }).update({ role: "support" })
    const outboxBefore = await db("staff_role_alert").count<{ count: string }[]>("*")
    await db("staff_role_assignment").where({ user_id: "owner_b" }).update({ role, assigned_by: "owner_a" })
    const audit = await db("staff_audit_entry").where({ target_id: "owner_b" }).orderBy("created_at", "desc").first()
    expect(audit).toMatchObject({ action: "staff.role_changed", actor_id: "owner_a", outcome: "ok", changes: { before: { role: "support" }, after: { role } } })
    expect(Number((await db("staff_audit_entry").count<{ count: string }[]>("*"))[0].count)).toBe(Number(before[0].count) + 2)
    expect(Number((await db("staff_role_alert").count<{ count: string }[]>("*"))[0].count)).toBe(Number(outboxBefore[0].count) + 1)
    await expect(db.transaction(async (tx) => { await tx("staff_role_assignment").where({ user_id: "owner_b" }).update({ role: "support" }); throw new Error("rollback") })).rejects.toThrow("rollback")
    expect((await db("staff_role_assignment").where({ user_id: "owner_b" }).first()).role).toBe(role)
  })

  it("commits the actual role service's before/after, actor and alert atomically", async () => {
    const service = staffModule()
    const change = await service.setStaffRole("owner_b", "manager", "owner_a")
    expect(change).toMatchObject({ before: "owner", changed: true, entryId: expect.any(String) })
    expect(await db("staff_audit_entry").where({ id: change.entryId }).first()).toMatchObject({ actor_id: "owner_a", changes: { before: { role: "owner" }, after: { role: "manager" } } })
    expect(await db("staff_role_alert").where({ id: change.entryId }).first()).toMatchObject({ actor_id: "owner_a", to_role: "manager" })
    const count = (await db("staff_audit_entry").count<{ count: string }[]>("*"))[0].count
    await expect(service.setStaffRole("owner_a", "support", "owner_b")).rejects.toThrow(/Keep at least one owner/)
    expect((await db("staff_audit_entry").count<{ count: string }[]>("*"))[0].count).toBe(count)
    expect(await service.setStaffRole("owner_b", "manager", "owner_a")).toEqual({ before: "manager", changed: false, entryId: null })
  })

  it.each(["route", "script"].flatMap((path) => ["owner", "manager"].map((role) => [path, role])))
  ("traces the actual %s %s grant to exactly one transactional audit/outbox pair", async (path, role) => {
    await staffModule().setStaffRole("owner_b", "support", "owner_a")
    const count = async () => Number((await db("staff_role_alert").count<{ count: string }[]>("*"))[0].count)
    const before = await count()
    const service = staffModule()
    const scope = { resolve: (name: string) => {
      if (name === "staff") return service
      if (name === "locking") return { execute: async (_key: string, action: () => Promise<unknown>) => action() }
      if (name === "user") return { listUsers: async () => [{ id: "owner_b", email: "target@example.com" }] }
      if (name === "logger") return { warn: () => undefined }
      throw new Error("No outbound services in this fixture")
    } }
    const run = () => path === "route"
      ? grantRole({ scope, params: { userId: "owner_b" }, body: { role }, auth_context: { actor_type: "user", actor_id: "owner_a" } } as never, { locals: {}, json: () => undefined } as never)
      : assignStaffRole({ container: scope, args: ["--email=target@example.com", `--role=${role}`] } as never)
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined)
    try {
      await withStaffAuthorization({ actorId: "owner_a", permissions: ["staff.manage"] }, run)
      expect(await count()).toBe(before + 1)
      const alert = await db("staff_role_alert").where({ target_user_id: "owner_b", to_role: role }).orderBy("created_at", "desc").first()
      expect(await db("staff_audit_entry").where({ id: alert.id })).toHaveLength(1)
      expect((await db("staff_role_assignment").where({ user_id: "owner_b" }).first()).role).toBe(role)
      await run()
      expect(await count()).toBe(before + 1)
    } finally { log.mockRestore() }
  })

  it("records the actual remover in a role-removal transaction", async () => {
    const change = await staffModule().setStaffRole("owner_b", null, "owner_a")
    expect(await db("staff_audit_entry").where({ id: change.entryId }).first()).toMatchObject({ actor_id: "owner_a", changes: { before: { role: "owner" }, after: { role: null } } })
  })

  it.each(["deleted", "deactivated", "unbound"])("rejects an actual service owner grant to a %s target", async (kind) => {
    if (kind === "deleted") await db.raw(exits.deletion, ["owner_b"])
    if (kind === "deactivated") await db.raw(exits.deactivation, ["owner_b"])
    if (kind === "unbound") await db.raw(exits["identity compensation"], ["owner_b"])
    await expect(staffModule().setStaffRole("owner_b", "owner", "owner_a")).rejects.toThrow(/does not exist|must have an active account/)
    expect(await owners()).toBe(1)
  })

  it("denies a paused owner self-regrant after another owner demotes the caller", async () => {
    const lock = await db.transaction()
    await lock.raw("update staff_owner_guard set generation = generation + 1 where id = true")
    const grant = withStaffAuthorization({ actorId: "owner_b", permissions: ["staff.manage"] }, () => staffModule().setStaffRole("owner_b", "owner", "owner_b"))
    const result = grant.then(() => null, (error) => error)
    await lock.raw(exits.demotion, ["owner_b"])
    await lock.commit()
    expect(await result).toMatchObject({ type: "forbidden" })
    expect((await db("staff_role_assignment").where({ user_id: "owner_b" }).first()).role).toBe("support")
  })

  it.each(["demotion", "deletion", "deactivation"])("denies a paused grant to another live account after caller %s", async (kind) => {
    await db.transaction(async (tx) => {
      await tx("user").insert({ id: "target" })
      await tx("auth_identity").insert({ id: "identity_target", app_metadata: { user_id: "target" } })
      await tx("staff_role_assignment").insert({ id: "assignment_target", user_id: "target", role: "support" })
    })
    const lock = await db.transaction()
    await lock.raw("update staff_owner_guard set generation = generation + 1 where id = true")
    const grant = withStaffAuthorization({ actorId: "owner_b", permissions: ["staff.manage"] }, () => staffModule().setStaffRole("target", "owner", "owner_b"))
    const result = grant.then(() => null, (error) => error)
    await lock.raw(exits[kind as keyof typeof exits], ["owner_b"])
    await lock.commit()
    expect(await result).toMatchObject({ type: kind === "demotion" ? "forbidden" : "unauthorized" })
    expect((await db("staff_role_assignment").where({ user_id: "target" }).first()).role).toBe("support")
  })

  it("keeps more than 100 parked grants out of the ordinary retry batch and reconciles receipts", async () => {
    await db("staff_role_alert").update({ delivered_at: new Date() })
    await db("staff_role_alert").insert(Array.from({ length: 105 }, (_, i) => ({
      id: `parked_${i}`, target_user_id: "owner_b", to_role: "manager", retry_state: "reconcile",
    })))
    await db("staff_role_alert").insert({ id: "later", target_user_id: "owner_b", to_role: "manager" })
    const service = staffModule()
    expect((await service.pendingRoleAlerts()).map((row) => row.id)).toEqual(["later"])
    const batch = await service.reconcilingRoleAlerts()
    expect(batch).toHaveLength(100)
    for (const row of batch) await service.deliverRoleAlert(row.id, async () => "uncertain")
    expect(await service.reconcilingRoleAlerts()).toHaveLength(5)
    await service.prepareRoleAlertAttempt("stable_key")
    await service.markRoleAlertAttempt("stable_key", "dispatched")
    await service.markRoleAlertAttempt("stable_key", "accepted", "test_receipt")
    await service.markRoleAlertAttempt("stable_key", "dispatched")
    expect(await service.roleAlertAttempt("stable_key")).toEqual({ state: "accepted", provider_receipt: "test_receipt" })
    await service.deliverRoleAlert("parked_0", async () => (await service.roleAlertAttempt("stable_key"))?.state === "accepted")
    expect(await db("staff_role_alert").where({ id: "parked_0" }).first()).toMatchObject({ delivered_at: expect.any(Date) })
  })

  it("holds shared grant ownership through a paused sender and marks delivery once", async () => {
    const alert = (await staffModule().pendingRoleAlerts())[0]
    let resume!: () => void
    let entered!: () => void
    const enteredSend = new Promise<void>((resolve) => { entered = resolve })
    const pause = new Promise<void>((resolve) => { resume = resolve })
    const send = jest.fn(async () => { entered(); await pause; return true })
    const first = staffModule().deliverRoleAlert(alert.id, send)
    await enteredSend
    const secondSend = jest.fn(async () => true)
    const second = staffModule().deliverRoleAlert(alert.id, secondSend)
    await new Promise<void>((resolve) => setTimeout(resolve, 30))
    expect(secondSend).not.toHaveBeenCalled()
    resume()
    await Promise.all([first, second])
    expect(send).toHaveBeenCalledTimes(1)
    expect(secondSend).not.toHaveBeenCalled()
    expect(await db("staff_role_alert").where({ id: alert.id }).first()).toMatchObject({ delivered_at: expect.any(Date) })
  })

  it("recovers an outbox claim when its transaction dies before sending", async () => {
    const alert = (await staffModule().pendingRoleAlerts())[0]
    // A crashed connection rolls back its uncommitted ownership, just as process death does.
    const dead = await db.transaction()
    await dead("staff_role_alert").where({ id: alert.id }).forUpdate().first()
    await dead.rollback()
    const send = jest.fn(async () => true)
    await staffModule().deliverRoleAlert(alert.id, send)
    expect(send).toHaveBeenCalledTimes(1)
    expect(await db("staff_role_alert").where({ id: alert.id }).first()).toMatchObject({ delivered_at: expect.any(Date) })
  })

  it.each([0, 1, 3])("installs the migration with %s existing live owners", async (count) => {
    const installSchema = `${schema}_install_${count}`
    const statements: string[] = []
    await Migration20261012010000.prototype.up.call({ addSql: (sql: string) => statements.push(sql) })
    await db.raw(`create schema "${installSchema}"`)
    try {
      await db.transaction(async (tx) => {
        await tx.raw(`set local search_path to "${installSchema}"`)
        for (const table of ["user", "auth_identity", "staff_role_assignment", "staff_audit_entry"]) {
          await tx.raw(`create table "${table}" (like "${schema}"."${table}" including defaults including constraints)`)
        }
        for (let i = 0; i < count; i++) {
          await tx("user").insert({ id: `existing_${i}` })
          await tx("auth_identity").insert({ id: `identity_${i}`, app_metadata: { user_id: `existing_${i}` } })
          await tx("staff_role_assignment").insert({ id: `assignment_${i}`, user_id: `existing_${i}`, role: "owner" })
        }
        for (const sql of statements) await tx.raw(sql)
        expect((await tx("staff_owner_guard").first()).required).toBe(count > 0)
      })
      await db.transaction(async (tx) => {
        await tx.raw(`set local search_path to "${installSchema}"`)
        if (count === 0) {
          await tx("user").insert({ id: "bootstrap" })
          await tx("auth_identity").insert({ id: "bootstrap_identity", app_metadata: { user_id: "bootstrap" } })
          await tx("staff_role_assignment").insert({ id: "bootstrap_role", user_id: "bootstrap", role: "owner" })
        } else {
          await tx("staff_role_assignment").where({ user_id: "existing_0" }).update({ role: "manager" })
        }
      }).then(() => { if (count === 1) throw new Error("Sole-owner exit unexpectedly committed") }, (error) => {
        if (count !== 1) throw error
        expect(error.message).toMatch(/Keep at least one owner/)
      })
    } finally { await db.raw(`drop schema "${installSchema}" cascade`) }
  })

  // Review staff-access-owner-5: an account whose invite acceptance is pending is refused on every route, so it is
  // not a live owner. An interrupted rollback (row reopened, worker gone before the role was withdrawn) must not let
  // the last usable owner leave.
  async function acceptedThenInterrupted(service: ReturnType<typeof staffModule>) {
    const before = await owners()
    await service.openPendingStaffAccount("invitee", "invite_1")
    await db("user").insert({ id: "invitee" })
    await db("auth_identity").insert({ id: "identity_invitee", app_metadata: { user_id: "invitee" } })
    await service.completeStaffInviteAcceptance("invitee", "owner", { type: "user", id: "owner_a" })
    expect(await owners()).toBe(before + 1)
    // Event release failed: the rollback reopens the row, then the process dies before setStaffRole(invitee, null).
    await service.reopenPendingStaffAccount("invitee", "invite_1")
  }

  it("refuses the last usable owner's self-demotion after an interrupted invite rollback", async () => {
    await db.raw(exits.deletion, ["owner_b"])
    const service = staffModule()
    await acceptedThenInterrupted(service)
    expect((await db("staff_role_assignment").where({ user_id: "invitee" }).first()).role).toBe("owner")
    expect((await db.raw("select staff_live_owner_count()::int as count")).rows[0].count).toBe(1)
    await expect(service.setStaffRole("owner_a", "manager", "owner_a")).rejects.toThrow(/Keep at least one owner/)
    for (const kind of ["demotion", "deletion", "deactivation", "role removal"] as const) {
      await expect(db.raw(exits[kind], ["owner_a"])).rejects.toThrow(/Keep at least one owner/)
    }
    expect((await db("staff_role_assignment").where({ user_id: "owner_a" }).first()).role).toBe("owner")
  })

  it("keeps a crashed pending account refused with its role: cleanup never settles it", async () => {
    await db.raw(exits.deletion, ["owner_b"])
    const service = staffModule()
    await acceptedThenInterrupted(service)
    await service.settlePendingStaffAccount("invitee")
    expect(await service.staffAccessSnapshot("invitee")).toEqual({ live: true, deactivated: false, invite: "pending", role: "owner" })
    expect(await owners()).toBe(1)
  })

  it("still lets an owner step down while another usable owner remains", async () => {
    const service = staffModule()
    await acceptedThenInterrupted(service)
    expect(await owners()).toBe(2)
    await service.setStaffRole("owner_a", "manager", "owner_a")
    expect((await db("staff_role_assignment").where({ user_id: "owner_a" }).first()).role).toBe("manager")
    expect(await owners()).toBe(1)
  })

  it("refuses reopening the acceptance of the only usable owner", async () => {
    await db.raw(exits.deletion, ["owner_b"])
    const service = staffModule()
    await service.openPendingStaffAccount("invitee", "invite_1")
    await db("user").insert({ id: "invitee" })
    await db("auth_identity").insert({ id: "identity_invitee", app_metadata: { user_id: "invitee" } })
    await service.completeStaffInviteAcceptance("invitee", "owner", { type: "user", id: "owner_a" })
    await service.setStaffRole("owner_a", "manager", "owner_a")
    await expect(service.reopenPendingStaffAccount("invitee", "invite_1")).rejects.toThrow(/Keep at least one owner/)
    expect((await db("staff_pending_account").where({ user_id: "invitee" }).first()).completed_at).not.toBeNull()
    expect(await owners()).toBe(1)
  })

  it("bumps the owner-guard mutex on every pending-row write", async () => {
    const generation = async () => Number((await db("staff_owner_guard").first()).generation)
    const before = await generation()
    await db("staff_pending_account").insert({ user_id: "nobody", invite_id: "invite_x" })
    await db("staff_pending_account").where({ user_id: "nobody" }).update({ completed_at: new Date() })
    await db("staff_pending_account").where({ user_id: "nobody" }).delete()
    expect(await generation()).toBe(before + 3)
  })

  it("Migration20261205090000 down() restores the previous count and mutex trigger, and up() is repeatable", async () => {
    const sqlOf = async (direction: "up" | "down") => {
      const out: string[] = []
      await Migration20261205090000.prototype[direction].call({ addSql: (sql: string) => out.push(sql) })
      return out
    }
    const state = async () => (await db.raw(`select md5(p.prosrc) as body,
      (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = ? and c.relname = 'staff_pending_account' and not t.tgisinternal) as triggers
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = ? and p.proname = 'staff_live_owner_count'`, [schema, schema])).rows[0]
    const upState = await state()
    expect(upState.triggers).toBe("staff_owner_commit,staff_owner_mutex")
    for (const sql of await sqlOf("down")) await db.raw(sql)
    expect(await state()).toEqual({ body: "a531a5b96e7426d335c0147f444d2422", triggers: "staff_pending_account_mutex" })
    for (const sql of await sqlOf("up")) await db.raw(sql)
    for (const sql of await sqlOf("up")) await db.raw(sql)
    expect(await state()).toEqual(upState)
  })

})
