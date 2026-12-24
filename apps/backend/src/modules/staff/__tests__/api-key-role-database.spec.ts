import knex from "knex"
import { validateStaffTestDatabase } from "./fixtures/database-safety"
import { randomUUID } from "node:crypto"
import StaffModuleService from "../service"
import { assertStaffAuthorization, withStaffAuthorization } from "../authorization"
import { Migration20261012010000 } from "../migrations/Migration20261012010000"
import { Migration20261015101948 } from "../migrations/Migration20261015101948"
import { Migration20261015235000 } from "../migrations/Migration20261015235000"
import { Migration20261204130000 } from "../migrations/Migration20261204130000"

// Isolated synthetic staff records only. Never query existing staff or customer tables.
const dbTests = process.env.STAFF_DATABASE_TESTS === "1" ? describe : describe.skip
const schema = `staff_guard_test_${process.pid}`
let db: ReturnType<typeof knex>

function serviceForDatabase() {
  type Adapter = { connection: typeof db; execute: (sql: string, args?: unknown[]) => Promise<Array<Record<string, unknown>>> }
  const adapter = (connection: typeof db): Adapter => ({ connection, execute: async (sql, args = []) => (await connection.raw(sql, args as never)).rows })
  const service = new (StaffModuleService as unknown as new (c: object) => StaffModuleService)({})
  const connectionOf = (context: { transactionManager: Adapter }) => context.transactionManager.connection
  Object.assign(service, {
    baseRepository_: { getFreshManager: () => adapter(db), transaction: (action: (manager: Adapter) => Promise<unknown>) => db.transaction((tx) => action(adapter(tx))) },
    listStaffApiKeyRoles: (filter: object, _config: unknown, context: { transactionManager: Adapter }) => connectionOf(context)("staff_api_key_role").where(filter).whereNull("deleted_at"),
    createStaffApiKeyRoles: async (row: object, context: { transactionManager: Adapter }) => (await connectionOf(context)("staff_api_key_role").insert({ id: randomUUID(), ...row }).returning("*"))[0],
    updateStaffApiKeyRoles: (row: { id: string }, context: { transactionManager: Adapter }) => connectionOf(context)("staff_api_key_role").where({ id: row.id }).update(row),
    deleteStaffApiKeyRoles: (id: string, context: { transactionManager: Adapter }) => connectionOf(context)("staff_api_key_role").where({ id }).delete(),
    createStaffAuditEntries: async (row: object, context: { transactionManager: Adapter }) => (await connectionOf(context)("staff_audit_entry").insert({ id: randomUUID(), ...row }).returning("*"))[0],
  })
  return service
}

dbTests("API key role transactions in PostgreSQL", () => {
  beforeAll(async () => {
    validateStaffTestDatabase(process.env.DATABASE_URL, process.env.STAFF_TEST_DATABASE_NAME, schema)
    const url = new URL(process.env.DATABASE_URL!)
    db = knex({ client: "pg", connection: url.toString(), pool: { min: 0, max: 2, afterCreate: (connection: { query: (sql: string, cb: (error: Error | null) => void) => void }, done: (error: Error | null, connection: unknown) => void) => connection.query(`set search_path to "${schema}"`, (error) => done(error, connection)) } })
    await db.raw(`create schema "${schema}"`)
    await db.raw(`create table "user" (id text primary key, metadata jsonb, deleted_at timestamptz);
      create table auth_identity (id text primary key, app_metadata jsonb);
      create table api_key (id text primary key, type text, revoked_at timestamptz, deleted_at timestamptz, token text, salt text);
      create table staff_role_assignment (id text primary key, user_id text, role text, assigned_by text, deleted_at timestamptz);
      create table staff_audit_entry (id text primary key, actor_id text, actor_role text, action text, outcome text, source text, target_type text, target_id text, summary text, changes jsonb, created_at timestamptz default now());`)
    const sql: string[] = []
    for (const Migration of [Migration20261012010000, Migration20261015101948, Migration20261015235000, Migration20261204130000]) {
      await Migration.prototype.up.call({ addSql: (statement: string) => sql.push(statement) })
    }
    for (const statement of sql) await db.raw(statement)
    await db.transaction(async (tx) => {
      await tx("user").insert([{ id: "user_owner" }, { id: "user_manager" }])
      await tx("auth_identity").insert([{ id: "auth_owner", app_metadata: { user_id: "user_owner" } }, { id: "auth_manager", app_metadata: { user_id: "user_manager" } }])
      await tx("staff_role_assignment").insert([{ id: "role_owner", user_id: "user_owner", role: "owner" }, { id: "role_manager", user_id: "user_manager", role: "manager" }])
      await tx("api_key").insert([{ id: "apk_test", type: "secret" }, { id: "apk_public", type: "publishable" }])
    })
  })
  afterAll(async () => {
    if (db) { await db.raw(`drop schema if exists "${schema}" cascade`); await db.destroy() }
  })

  it("persists one safe audit row with the assignment and refuses non-owners", async () => {
    const service = serviceForDatabase()
    await expect(service.setApiKeyStaffRole("apk_test", "integration", "user_manager")).rejects.toMatchObject({ type: "forbidden" })
    const change = await service.setApiKeyStaffRole("apk_test", "integration", "user_owner")
    expect(change).toMatchObject({ changed: true, before: null })
    expect(await db("staff_api_key_role").select("api_key_id", "role")).toEqual([{ api_key_id: "apk_test", role: "integration" }])
    const entries = await db("staff_audit_entry").where({ target_type: "api-key", target_id: "apk_test" })
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ id: change.entryId, actor_id: "user_owner", actor_role: "owner", changes: { before: { role: null }, after: { role: "integration" } } })
    await service.setApiKeyStaffRole("apk_test", "integration", "user_owner")
    expect(await db("staff_audit_entry").where({ target_type: "api-key" })).toHaveLength(1)
    await expect(service.setApiKeyStaffRole("apk_public", "integration", "user_owner")).rejects.toThrow()
  })

  it("rolls back a role change on an actual audit INSERT failure", async () => {
    await db.raw(`create function refuse_key_audit() returns trigger language plpgsql as $$ begin
      if new.target_type = 'api-key' then raise exception 'audit unavailable'; end if; return new; end $$;
      create trigger refuse_key_audit before insert on staff_audit_entry for each row execute function refuse_key_audit();`)
    const service = serviceForDatabase()
    await expect(service.setApiKeyStaffRole("apk_test", "accountant", "user_owner")).rejects.toThrow("audit unavailable")
    expect(await db("staff_api_key_role").select("role")).toEqual([{ role: "integration" }])
    await db.raw("drop trigger refuse_key_audit on staff_audit_entry; drop function refuse_key_audit()")
  })

  // Direct persistence has no request identity. The fence must therefore be in PostgreSQL,
  // independent of service wrappers, request enrichment and the application lock lease.
  it.each([
    ["role insertion", "insert into staff_api_key_role (id, api_key_id, role, assigned_by) values (?, ?, 'integration', 'script')", true],
    ["role restriction", "update staff_api_key_role set role = 'integration' where api_key_id = ?"],
    ["role removal", "delete from staff_api_key_role where api_key_id = ?"],
    ["role soft deletion", "update staff_api_key_role set deleted_at = now() where api_key_id = ?"],
    ["role reassignment", "update staff_api_key_role set api_key_id = 'apk_reassigned' where api_key_id = ?"],
    ["key revocation", "update api_key set revoked_at = now() where id = ?"],
    ["key soft deletion", "update api_key set deleted_at = now() where id = ?"],
    ["key deletion", "delete from api_key where id = ?"],
    ["key type change", "update api_key set type = 'publishable' where id = ?"],
    ["credential rotation", "update api_key set token = 'synthetic', salt = 'synthetic' where id = ?"],
    ["key insertion", "insert into api_key (id, type) values (? || '_new', 'secret')"],
    ["key replacement", "insert into api_key (id, type) values (?, 'secret') on conflict (id) do update set revoked_at = now()"],
  ] as Array<[string, string, boolean?]>)("fences direct %s after authorization observation until effect completion", async (_name, sql, unassigned = false) => {
    const id = `apk_${randomUUID()}`
    await db("api_key").insert({ id, type: "secret" })
    if (!unassigned) await db("staff_api_key_role").insert({ id, api_key_id: id, role: "legacy_full", assigned_by: "script" })
    const effect = await db.transaction()
    const writer = await db.transaction()
    const events: string[] = []
    let write: Promise<unknown> | undefined
    try {
      await withStaffAuthorization({ actorId: id, actorType: "api-key", permissions: ["payments.refund"] }, () =>
        assertStaffAuthorization({ execute: async (query: string, args: unknown[] = []) => (await effect.raw(query, args as never)).rows }))
      const [{ pid }] = (await writer.raw("select pg_backend_pid() as pid")).rows
      write = writer.raw(sql, unassigned ? [id, id] : [id]).then(async () => {
        await writer.commit()
        await writer.executionPromise
        events.push("writer committed")
      })
      // Observe an actual lock wait on the second connection, not an arbitrary sleep or a mock.
      // The observer uses the effect connection, so this regression needs exactly two connections.
      let blocked = false
      const deadline = Date.now() + 2000
      while (!events.length && Date.now() < deadline) {
        const [row] = (await effect.raw("select cardinality(pg_blocking_pids(?)) > 0 as blocked", [pid])).rows
        if (row.blocked) { blocked = true; break }
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(blocked).toBe(true)
      expect(events).toEqual([])
      events.push("effect completed")
      await effect.commit()
      await effect.executionPromise
      await write
      expect(events).toEqual(["effect completed", "writer committed"])
    } finally {
      await effect.rollback()
      if (write) await write
      await writer.rollback()
    }
  })

  it.each(["read committed", "repeatable read", "serializable"])("refuses stale %s authorization when a direct restriction commits first", async (isolation) => {
    const id = `apk_${randomUUID()}`
    await db("api_key").insert({ id, type: "secret" })
    const effect = await db.transaction()
    const writer = await db.transaction()
    try {
      await effect.raw(`set transaction isolation level ${isolation}`)
      // Pin an old snapshot before the independent writer changes the role.
      await effect("api_key").where({ id }).first()
      await writer("staff_api_key_role").insert({ id, api_key_id: id, role: "integration", assigned_by: "script" })
      await writer.commit()
      await writer.executionPromise
      const authorize = withStaffAuthorization({ actorId: id, actorType: "api-key", permissions: ["payments.refund"] }, () =>
        assertStaffAuthorization({ execute: async (query: string, args: unknown[] = []) => (await effect.raw(query, args as never)).rows }))
      if (isolation === "read committed") await expect(authorize).rejects.toMatchObject({ type: "forbidden" })
      else await expect(authorize).rejects.toMatchObject({ code: "40001" })
    } finally {
      await effect.rollback()
      await writer.rollback()
    }
  })
})
