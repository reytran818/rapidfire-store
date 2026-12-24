import knex from "knex"
import { validateStaffTestDatabase } from "./fixtures/database-safety"
import { Migration20261012010000 } from "../migrations/Migration20261012010000"
import { Migration20261017120000 } from "../migrations/Migration20261017120000"

// Drift guard: the functions installed by the original migration must equal the ones the repair migration (and so
// the code) expects, and the repair must be idempotent. Runs in a temporary schema of the lane database.
const databaseUrl = process.env.DATABASE_URL
const dbTests = process.env.STAFF_DATABASE_TESTS === "1" ? describe : describe.skip
const schema = `staff_guard_test_${process.pid}`
const FUNCTIONS = ["staff_live_owner_count", "staff_enforce_live_owner", "staff_record_role_change", "staff_audit_role_assignment"]
let db: ReturnType<typeof knex>

const run = async (migration: { prototype: { up: (this: unknown) => Promise<void> } }) => {
  const statements: string[] = []
  await migration.prototype.up.call({ addSql: (sql: string) => statements.push(sql) })
  for (const sql of statements) await db.raw(sql)
}
const bodies = async () => (await db.raw(
  `select p.proname, p.prosrc, p.proconfig::text as config from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = ? and p.proname = any(?) order by p.proname`, [schema, FUNCTIONS])).rows
const triggers = async () => (await db.raw(
  `select c.relname, t.tgname, pg_get_triggerdef(t.oid) as def from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = ? and not t.tgisinternal order by c.relname, t.tgname`, [schema])).rows

dbTests("installed staff trigger functions", () => {
  beforeAll(async () => {
    if (!databaseUrl) throw new Error("A lane database is required")
    validateStaffTestDatabase(databaseUrl, process.env.STAFF_TEST_DATABASE_NAME, schema)
    db = knex({ client: "pg", connection: databaseUrl, pool: { min: 1, max: 1, afterCreate: (c: { query: (s: string, cb: (e: Error | null) => void) => void }, done: (e: Error | null, c: unknown) => void) => c.query(`set search_path to "${schema}"`, (e) => done(e, c)) } })
    await db.raw(`create schema "${schema}"`)
    await db.raw(`create table "user" (id text primary key, metadata jsonb, deleted_at timestamptz);
      create table auth_identity (id text primary key, app_metadata jsonb);
      create table staff_role_assignment (id text primary key, user_id text, role text, assigned_by text, deleted_at timestamptz);
      create table staff_audit_entry (id text primary key, actor_id text, actor_role text, action text, outcome text, source text, target_type text, target_id text, summary text, changes jsonb, created_at timestamptz default now(), updated_at timestamptz default now());`)
    await run(Migration20261012010000)
  })
  afterAll(async () => { if (db) { await db.raw(`drop schema if exists "${schema}" cascade`); await db.destroy() } })

  it("the repair migration installs exactly the bodies, settings and triggers the original migration did", async () => {
    const before = { functions: await bodies(), triggers: await triggers() }
    expect(before.functions.map((f: { proname: string }) => f.proname)).toEqual([...FUNCTIONS].sort())
    await run(Migration20261017120000)
    await run(Migration20261017120000) // idempotent
    expect({ functions: await bodies(), triggers: await triggers() }).toEqual(before)
  })

  it("repairs a database holding an older body that never records the audit", async () => {
    await db.raw(`create or replace function staff_record_role_change(target text, actor text, was text, becomes text) returns void language plpgsql as $$ begin return; end $$`)
    await run(Migration20261017120000)
    await db("user").insert({ id: "u1" }); await db("auth_identity").insert({ id: "a1", app_metadata: { user_id: "u1" } })
    const entry = await db.transaction(async (tx) => {
      await tx("staff_role_assignment").insert({ id: "r1", user_id: "u1", role: "owner", assigned_by: "script" })
      return (await tx.raw("select current_setting('rapidfire.staff_role_entry', true) as id")).rows[0].id
    })
    expect(entry).toMatch(/^stfaud_/)
    expect(await db("staff_audit_entry").where({ id: entry }).first()).toMatchObject({ target_id: "u1", changes: { before: { role: null }, after: { role: "owner" } } })
    await expect(db("staff_role_assignment").where({ user_id: "u1" }).update({ role: "support" })).rejects.toThrow(/Keep at least one owner/)
  })
})
