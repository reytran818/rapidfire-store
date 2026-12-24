// Database environment for the integration:http stage (medusaIntegrationTestRunner from @medusajs/test-utils).
//
// Two facts about that runner decide whether the stage can run against a local PostgreSQL with an ordinary role:
// 1. It turns SSL on for the application's pool unless the database URL contains the word "localhost"
//    (medusa-test-runner-utils/config.js). DB_HOST=127.0.0.1 therefore means SSL, a local server without SSL refuses
//    every connection, and the pool hides the error (propagateCreateError: false): four minutes of "Pg connection
//    failed ... Timeout acquiring a connection", then "Could not resolve 'sales_channel'" because the app never booted.
// 2. Before every test it restores the database from a template and first cancels and terminates EVERY process
//    connected to it (medusa-test-runner-utils/postgres-template.js). Autovacuum workers count as superuser processes,
//    so a role without SUPERUSER gets "permission denied to cancel query" whenever autovacuum happens to be on the
//    test database. DROP DATABASE and CREATE DATABASE ... TEMPLATE stop autovacuum workers themselves, so the runner
//    only needs to signal client backends.
// Plain CommonJS: jest.config.js, the global setup and the per-file setup all require it untransformed.

const fs = require("fs")
const path = require("path")

// Only the exact addresses "localhost" resolves to. Any other 127.x address may be a different local server.
const LOOPBACK = new Set(["127.0.0.1", "::1", "[::1]"])

function isLoopbackIp(host) {
  return typeof host === "string" && LOOPBACK.has(host)
}

/** The host the runner should be given. Unset stays unset (the runner's own default is "localhost"). */
function normalizeDbHost(env) {
  const host = env.DB_HOST
  if (isLoopbackIp(host)) return { host: "localhost", changed: true }
  return { host: host || "localhost", changed: false }
}

/** The runner's SSL rule, copied from medusa-test-runner-utils/config.js. */
function runnerUsesSsl(clientUrl) {
  return !String(clientUrl).includes("localhost")
}

const SIGNAL_QUERY = /^(\s*SELECT\s+pg_(?:cancel|terminate)_backend\(pid\)\s+FROM\s+pg_stat_activity\s+WHERE\s+datname\s*=\s*\$1\s+AND\s+pid\s*<>\s*pg_backend_pid\(\))(\s*;?\s*)$/i
const CLIENT_ONLY = " AND backend_type = 'client backend'"

/** Limits the runner's cancel/terminate query to client backends; any other text is returned unchanged. */
function restrictSignalQuery(text) {
  if (typeof text !== "string") return text
  const m = SIGNAL_QUERY.exec(text)
  if (!m) return text
  return `${m[1]}${CLIENT_ONLY}${m[2] || ";"}`
}

// The test runners CREATE and DROP the databases they are given, so only throwaway names are accepted.
const TEMP_DB_NAME = /^rf_itest_[a-z0-9_]+$/

// The same dotenv and dotenv-expand copies @medusajs/utils' loadEnv uses, so values are expanded exactly as the app sees them.
function loaderModule(name) {
  try {
    return require(require.resolve(name, { paths: [path.dirname(require.resolve("@medusajs/utils"))] }))
  } catch {
    return require(name)
  }
}

function databaseNameOf(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) || null
  } catch {
    return null // An unreadable URL names nothing here; the runner reports it.
  }
}

/**
 * Database names the application itself uses: DATABASE_URL and DB_NAME from env, then .env.test, then .env, each as
 * written AND after variable expansion the way loadEnv("test") applies it (first value wins, the shell beats the files,
 * `${VAR}` expanded with dotenv-expand). `unexpanded` lists the keys whose final value still holds "${".
 */
function appDatabaseNames(env, dir) {
  const dotenv = loaderModule("dotenv")
  const sources = [env]
  const parsed = {}
  for (const file of [".env.test", ".env"]) {
    try {
      const p = dotenv.parse(fs.readFileSync(path.join(dir, file)))
      sources.push(p)
      for (const k of Object.keys(p)) if (!Object.prototype.hasOwnProperty.call(parsed, k)) parsed[k] = p[k]
    } catch {
      // A missing file names nothing.
    }
  }
  const finalEnv = { ...env }
  for (const k of Object.keys(parsed)) if (!Object.prototype.hasOwnProperty.call(finalEnv, k)) finalEnv[k] = parsed[k]
  loaderModule("dotenv-expand").expand({ parsed: { ...parsed }, processEnv: finalEnv })
  sources.push(finalEnv)
  const names = new Set()
  for (const src of sources) {
    if (src.DB_NAME) names.add(src.DB_NAME)
    if (src.DATABASE_URL) {
      const name = databaseNameOf(src.DATABASE_URL)
      if (name) names.add(name)
    }
  }
  const unexpanded = ["DATABASE_URL", "DB_NAME"].filter((k) => typeof finalEnv[k] === "string" && finalEnv[k].includes("${"))
  return Object.assign(names, { unexpanded })
}

/** Null when the runner may create and drop `name`, otherwise the reason it may not. */
function tempDbNameProblem(name, env = process.env, dir = path.join(__dirname, "..")) {
  if (typeof name !== "string" || !TEMP_DB_NAME.test(name)) {
    return `database name "${String(name ?? "")}" is not a throwaway test name (it must match ${TEMP_DB_NAME.source}, for example rf_itest_<lane>_http)`
  }
  const app = appDatabaseNames(env, dir)
  if (app.unexpanded.length) {
    return `${app.unexpanded.join(" and ")} still holds an unexpanded "\${" after loading the env files, so the application database cannot be compared`
  }
  // The http runner also creates and drops `<name>-template` (medusa-test-runner.js).
  for (const n of [name, `${name}-template`]) {
    if (app.has(n)) return `database name "${n}" is the application database (DATABASE_URL or DB_NAME); the runner would drop it`
  }
  // Independent of any list of derived names (`_http`, `_cart`, `-template`, or one a future spec adds): no
  // application database may start with the name, so nothing the runners derive from it can be the application's.
  for (const n of app) {
    if (n.startsWith(name)) {
      return `application database "${n}" (DATABASE_URL or DB_NAME) starts with "${name}", so a name derived from it could be the application database`
    }
  }
  return null
}

/** The databases verify --integration derives from a base name, and every reason one of them may not be used. */
function verifyIntegrationDbNames(base, env = process.env, dir = path.join(__dirname, "..")) {
  const names = ["http", "cart", "customer", "order"].map((s) => `${base}_${s}`)
  const problems = []
  const baseProblem = tempDbNameProblem(base, env, dir)
  if (baseProblem) problems.push(baseProblem)
  for (const n of names) {
    const p = tempDbNameProblem(n, env, dir)
    if (p && !baseProblem) problems.push(p)
  }
  return { names, problems }
}

/** Every database the integration:modules project can create or clear from a base DB_TEMP_NAME: the base itself
 * (affiliate, cashapp, loyalty and staff specs) and the writer-guard databases (integration-tests/modules). */
function moduleIntegrationDbNames(base) {
  return [base, ...["cart", "customer", "order"].map((s) => `${base}_${s}`)]
}

module.exports = { moduleIntegrationDbNames, TEMP_DB_NAME, tempDbNameProblem, verifyIntegrationDbNames, isLoopbackIp, normalizeDbHost, runnerUsesSsl, restrictSignalQuery, CLIENT_ONLY }
