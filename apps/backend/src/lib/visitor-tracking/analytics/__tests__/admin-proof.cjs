/* Run from the repo root. Chrome must already be on the lane CDP port. Starts only the lane backend. */
const fs = require("node:fs")
const path = require("node:path")
const { spawn } = require("node:child_process")
const { Client } = require("pg")
const { parse } = require("dotenv")
const assert = require("node:assert/strict")
const out = path.resolve(process.argv[2])
const original = new URL(parse(fs.readFileSync("apps/backend/.env")).DATABASE_URL)
assert.equal(original.pathname, "/rl_analytics_dashboard")
assert.ok(["127.0.0.1", "localhost"].includes(original.hostname))
const name = "rf_itest_analytics_dashboard_admin"
const target = new URL(original)
target.pathname = "/" + name
const db = new Client({ connectionString: original.toString() })
let created = false,
  server
async function main() {
  fs.rmSync(path.join(out, "browser-results.json"), { force: true })
  await db.connect()
  try {
    assert.equal(
      (await db.query("select count(*)::int as n from pg_database where datname=$1", [name])).rows[0].n,
      0,
      "Test database already exists",
    )
    await db.query(`create database ${name}`)
    created = true
    const env = {
      ...process.env,
      DATABASE_URL: target.toString(),
      CHOKIDAR_USEPOLLING: "true",
      CHOKIDAR_INTERVAL: "2000",
      MEDUSA_WORKER_MODE: "server",
      MEDUSA_DISABLE_TELEMETRY: "1",
      AI_FEATURES: "test",
      TRACKING_ENABLED: "false",
    }
    const migrationLog = fs.openSync(path.join(out, "proof-migrate.log"), "w")
    const migration = await new Promise((resolve) => {
      const child = spawn("lane-heavy", ["npx", "medusa", "db:migrate"], {
        cwd: "apps/backend",
        env,
        stdio: ["ignore", migrationLog, migrationLog],
      })
      child.on("exit", resolve)
    })
    fs.closeSync(migrationLog)
    assert.equal(migration, 0, "Fresh integration migrations failed")
    const log = fs.openSync(path.join(out, "backend-proof.log"), "w")
    server = spawn("lane-dev", ["backend"], { env, detached: true, stdio: ["ignore", log, log] })
    fs.closeSync(log)
    let ready = false
    for (let n = 0; n < 180; n++) {
      if (server.exitCode != null) throw Error("Lane server exited")
      try {
        if ((await fetch("http://127.0.0.1:12120/health", { signal: AbortSignal.timeout(2000) })).ok) {
          ready = true
          break
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 2000))
    }
    assert.ok(ready, "Lane backend did not become ready")
    const result = await new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        ["apps/backend/src/lib/visitor-tracking/analytics/__tests__/browser.cjs", out],
        { env, stdio: "inherit" },
      )
      child.on("exit", resolve)
    })
    assert.equal(result, 0, "Browser proof failed")
  } finally {
    if (server) {
      try {
        process.kill(-server.pid, "SIGTERM")
      } catch {}
      await new Promise((r) => setTimeout(r, 3000))
      try {
        process.kill(-server.pid, "SIGKILL")
      } catch {}
    }
    if (created) {
      await db.query(`drop database ${name} with (force)`)
      console.log("Isolated admin database removed; fresh migrated schema, all TEST rows removed")
      const report = path.join(out, "browser-results.json")
      if (fs.existsSync(report)) {
        const result = JSON.parse(fs.readFileSync(report, "utf8"))
        result.cleaned = true
        fs.writeFileSync(report, JSON.stringify(result, null, 2))
      }
    }
    await db.end()
  }
}
main().catch((e) => {
  console.error("Admin runner failed", e.code ?? e.name)
  process.exitCode = 1
})
