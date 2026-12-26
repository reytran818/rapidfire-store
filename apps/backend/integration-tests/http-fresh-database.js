// Before every suite of TEST_TYPE=integration:http: the database of the suite before is gone.
// The Medusa runner creates its database only when it is missing and drops it after the suite. But when the application
// has not stopped after 5 seconds it gives up before the drop, and a run that was killed never gets there. Seen on a busy
// computer on 2026-12-26: a refresh of the search index waited 60 seconds for a connection, and every test of the next
// suite failed with 'Countries with codes: "us" are already assigned to a region'. Which suite comes next depends on the
// order Jest picks, so the same code passed elsewhere.
const { Client } = require("@medusajs/framework/pg")
const { tempDbNameProblem } = require("./http-env")

async function dropLeftoverDatabase() {
  const name = process.env.DB_TEMP_NAME
  const problem = tempDbNameProblem(name)
  if (problem) throw new Error(`integration:http: refused before any connection: ${problem}`)
  // The same connection the runner uses to create and drop (postgres-template.js), without SSL.
  const client = new Client({
    host: process.env.DB_HOST ?? "localhost",
    port: parseInt(process.env.DB_PORT ?? "5432"),
    user: process.env.DB_USERNAME ?? "postgres",
    password: process.env.DB_PASSWORD || undefined,
    database: process.env.DB_WAITINGROOM_DATABASE ?? "postgres",
    ssl: false,
  })
  await client.connect()
  try {
    for (const db of [name, `${name}-template`]) {
      // Not DROP ... WITH (FORCE): while Postgres is cleaning the database up by itself, only a superuser may do that. A
      // plain DROP stops the clean-up and waits up to 5 seconds for the clients that are ended here.
      await client.query(`ALTER DATABASE "${db}" WITH ALLOW_CONNECTIONS false`).catch(() => undefined)
      await client.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend'",
        [db]
      )
      await client.query(`DROP DATABASE IF EXISTS "${db}"`)
    }
  } finally {
    await client.end().catch(() => undefined)
  }
}

if (process.env.TEST_TYPE === "integration:http") beforeAll(dropLeftoverDatabase, 60_000)

module.exports = { dropLeftoverDatabase }
