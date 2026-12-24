// Global setup for TEST_TYPE=integration:http. Jest runs it before any test file, so before the runner's first
// statement. It first refuses a DB_TEMP_NAME the runner must not create and drop (anything but rf_itest_..., or the
// application database), without opening any connection. Then it opens one connection to the waiting-room database
// the way the runner's own create/drop connections do (host, port, role, password, no SSL), so a wrong host, role or
// password fails in seconds with a message that names the setting, instead of four minutes of pool retries followed
// by "Could not resolve 'sales_channel'". The application's pool gets SSL unless the host is "localhost"; that is
// only reported here (app_ssl), not probed. Never prints a password or a connection URL.
const { Client } = require("pg")
const { runnerUsesSsl, tempDbNameProblem } = require("./http-env")

module.exports = async function preflight() {
  const host = process.env.DB_HOST ?? "localhost"
  const user = process.env.DB_USERNAME ?? "postgres"
  const port = parseInt(process.env.DB_PORT ?? "5432")
  const database = process.env.DB_WAITINGROOM_DATABASE ?? "postgres"
  const appSsl = runnerUsesSsl(`@${host}:`)
  const where = `DB_HOST=${host} DB_PORT=${port} DB_USERNAME=${user} database=${database} ssl=off app_ssl=${appSsl ? "on" : "off"}`
  const fail = (why) => {
    throw new Error(
      `integration:http preflight: ${why}\n  settings: ${where}\n` +
        "  The runner turns SSL on for the app's pool unless the host is \"localhost\"; DB_HOST 127.0.0.1 or ::1 is mapped to localhost in jest.config.js.\n" +
        "  The role must be able to CREATE DATABASE (the runner creates and drops DB_TEMP_NAME and a template copy).\n" +
        "  Recipe: AGENTS.md, \"Backend workflow integration stage\"."
    )
  }
  if (!process.env.DB_TEMP_NAME) fail("DB_TEMP_NAME is not set (a disposable database name, for example rf_itest_<lane>_http)")
  const nameProblem = tempDbNameProblem(process.env.DB_TEMP_NAME)
  if (nameProblem) fail(`refused before any connection: ${nameProblem}`)
  // ssl: false like the runner's waiting-room and create/drop connections (postgres-template.js, database.js).
  const client = new Client({ host, port, user, password: process.env.DB_PASSWORD || undefined, database, ssl: false, connectionTimeoutMillis: 10_000 })
  try {
    await client.connect()
  } catch (e) {
    fail(`cannot connect (${e.code || "error"}: ${e.message})`)
  }
  try {
    const { rows } = await client.query("select rolcreatedb or rolsuper as can_create from pg_roles where rolname = current_user")
    if (!rows[0]?.can_create) fail("the role cannot CREATE DATABASE")
  } finally {
    await client.end().catch(() => undefined)
  }
}
