const fs = require("node:fs")
const swc = require("@swc/core")
const knex = require("knex")

// The subprocess runs the same TypeScript services as Jest, then is killed at a real commit/send boundary.
require.extensions[".ts"] = (module, filename) => {
  const { code } = swc.transformSync(fs.readFileSync(filename, "utf8"), {
    filename, jsc: { parser: { syntax: "typescript", decorators: true }, transform: { legacyDecorator: true } },
    module: { type: "commonjs" },
  })
  module._compile(code, filename)
}
const { staffModule, notificationModule, alertScope } = require("./notification-storage.ts")
const { alertRoleChange } = require("../../../../lib/staff/alerts.ts")
const schema = process.env.STAFF_TEST_SCHEMA
const { validateStaffTestDatabase } = require("./database-safety.js")
try { validateStaffTestDatabase(process.env.DATABASE_URL, process.env.STAFF_TEST_DATABASE_NAME, schema) } catch { process.exit(2) }
const db = knex({ client: "pg", connection: process.env.DATABASE_URL, pool: {
  min: 0, max: 3, afterCreate: (connection, done) => connection.query(`set search_path to "${schema}"`, (error) => done(error, connection)),
} })
const pause = async (phase) => {
  if (process.env.STAFF_TEST_DEATH_PHASE !== phase) return
  process.send({ phase })
  await new Promise(() => {})
}
const notification = notificationModule(db, {
  committed: () => pause("notification_committed"), accepted: () => pause("provider_accepted"),
})
const staff = staffModule(db)
const markAttempt = staff.markRoleAlertAttempt.bind(staff)
staff.markRoleAlertAttempt = async (...args) => {
  await markAttempt(...args)
  if (args[1] === "accepted") await pause("receipt_committed")
}
const scope = alertScope(staff, notification)
staff.deliverRoleAlert(process.env.STAFF_TEST_ALERT_ID, () => alertRoleChange(scope, {
  actorId: "actor", targetUserId: "target", from: "support", to: "owner", entryId: process.env.STAFF_TEST_ALERT_ID,
})).then(() => process.exit(0), () => process.exit(3))
