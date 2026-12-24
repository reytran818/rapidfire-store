import { fork, type ChildProcess } from "node:child_process"
import { join } from "node:path"
import knex from "knex"
import { validateStaffTestDatabase } from "./fixtures/database-safety"
import { Migration20261013010000 } from "../migrations/Migration20261013010000"
import { retryStaffRoleAlerts } from "../../../lib/staff/role-change"
import { notificationModule, staffModule, alertScope } from "./fixtures/notification-storage"

jest.mock("../../../lib/email/config", () => {
  const actual = jest.requireActual("../../../lib/email/config")
  return { ...actual, loadEmailRuntimeConfig: () => actual.loadEmailRuntimeConfig({
    NODE_ENV: "test", EMAIL_PROVIDER: "resend", STAFF_ALERT_EMAILS: "security@example.com", EMAIL_DEV_ALLOWLIST: "security@example.com",
    MEDUSA_BACKEND_URL: "http://127.0.0.1:12020", STOREFRONT_URL: "http://127.0.0.1:12021",
  }) }
})

const dbTests = process.env.STAFF_DATABASE_TESTS === "1" ? describe : describe.skip
const schema = `staff_dispatch_test_${process.pid}`
let db: ReturnType<typeof knex>
const children = new Set<ChildProcess>()

// The provider is a local stand-in with stable request idempotency. Both services and commit boundaries are real.
dbTests("grant recovery across real process death", () => {
  jest.setTimeout(60_000)
  beforeAll(async () => {
    validateStaffTestDatabase(process.env.DATABASE_URL, process.env.STAFF_TEST_DATABASE_NAME, schema)
    db = knex({ client: "pg", connection: process.env.DATABASE_URL, pool: { min: 0, max: 4, afterCreate: (connection: { query: (sql: string, done: (error: Error | null) => void) => void }, done: (error: Error | null, connection: unknown) => void) => connection.query(`set search_path to "${schema}"`, (error) => done(error, connection)) } })
    await db.raw(`create schema "${schema}"`)
    await db.raw(`create table staff_role_alert (id text primary key, actor_id text, target_user_id text, from_role text, to_role text, delivered_at timestamptz, created_at timestamptz default now());
      create table notification_dispatch (id text primary key, idempotency_key text unique, status text, payload jsonb, created_at timestamptz default now());
      create table provider_delivery (key text primary key);`)
    const statements: string[] = []
    await Migration20261013010000.prototype.up.call({ addSql: (sql: string) => statements.push(sql) })
    for (const sql of statements) await db.raw(sql)
  })
  beforeEach(async () => {
    await db.raw("truncate staff_role_alert, staff_role_alert_attempt, notification_dispatch, provider_delivery")
    await db("staff_role_alert").insert({ id: "grant_crash", actor_id: "actor", target_user_id: "target", from_role: "support", to_role: "owner" })
  })
  afterAll(async () => {
    for (const child of children) child.kill("SIGKILL")
    if (db) { await db.raw(`drop schema if exists "${schema}" cascade`); await db.destroy() }
  })

  it.each([
    ["notification_committed", false], ["provider_accepted", false],
    ["notification_committed", true], ["receipt_committed", true], ["provider_accepted", true],
  ])("recovers exactly one grant after SIGKILL at %s (past cutoff: %s), with a second sender waiting", async (phase, pastCutoff) => {
    const child = fork(join(__dirname, "fixtures/alert-crash.js"), [], {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: { ...process.env, NODE_ENV: "test", STAFF_TEST_SCHEMA: schema, STAFF_TEST_ALERT_ID: "grant_crash", STAFF_TEST_DEATH_PHASE: phase,
        EMAIL_PROVIDER: "resend", STAFF_ALERT_EMAILS: "security@example.com", EMAIL_DEV_ALLOWLIST: "security@example.com",
        EMAIL_REPLY_TO: "", EMAIL_COMPLIANCE_FOOTER: "", EMAIL_POSTAL_ADDRESS: "",
        MEDUSA_BACKEND_URL: "http://127.0.0.1:12020", STOREFRONT_URL: "http://127.0.0.1:12021",
      },
    })
    children.add(child)
    const exit = new Promise<void>((resolve) => child.once("exit", () => { children.delete(child); resolve() }))
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("The isolated sender did not reach its crash boundary")), 30_000)
        child.once("message", (message) => { clearTimeout(timer); if ((message as { phase: string }).phase === phase) resolve(); else reject(new Error("Unexpected sender boundary")) })
        child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Isolated sender exited before its boundary (${code})`)) })
      })
      const notifications = notificationModule(db)
      const staff = staffModule(db)
      const scope = alertScope(staff, notifications)
      if (pastCutoff) await db("notification_dispatch").update({ created_at: new Date(Date.now() - 25 * 60 * 60_000) })
      const retry = retryStaffRoleAlerts(scope)
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
      expect((await db("notification_dispatch").where({ status: "success" }))).toHaveLength(0)
      child.kill("SIGKILL")
      await exit
      await retry
      expect(await db("provider_delivery")).toHaveLength(1)
      expect(await db("staff_role_alert").first()).toMatchObject({ delivered_at: expect.any(Date) })
      expect(await db("notification_dispatch").where({ status: "success" })).toHaveLength(1)
      await retryStaffRoleAlerts(scope)
      expect(await db("provider_delivery")).toHaveLength(1)
    } finally {
      if (children.has(child)) { child.kill("SIGKILL"); await exit }
    }
  })

  it("settles a timed-out provider acceptance from the reconciliation queue and persists the resend receipt", async () => {
    let timeout = true
    const notifications = notificationModule(db, { accepted: async () => {
      if (timeout) { timeout = false; throw new Error("provider timeout after acceptance") }
    } })
    const scope = alertScope(staffModule(db), notifications)
    await retryStaffRoleAlerts(scope)
    expect((await db("staff_role_alert").first()).delivered_at).toBeNull()
    expect(await db("provider_delivery")).toHaveLength(1)
    await db("notification_dispatch").update({ created_at: new Date(Date.now() - 25 * 60 * 60_000) })
    await db("staff_role_alert").update({ retry_state: "reconcile", reconcile_after: new Date(0) })
    await Promise.all([retryStaffRoleAlerts(scope), retryStaffRoleAlerts(scope)])
    expect(await db("staff_role_alert").first()).toMatchObject({ delivered_at: expect.any(Date) })
    expect(await db("staff_role_alert_attempt").first()).toMatchObject({ state: "accepted", provider_receipt: "test_receipt" })
    expect(await db("provider_delivery")).toHaveLength(1)
  })

})
