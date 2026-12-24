const path = require("node:path")
const Module = require("node:module")
const childProcess = require("node:child_process")

function rejectLibpqOverrides(env) {
  for (const [key, value] of Object.entries(env)) {
    if (/^PG/i.test(key) && value !== undefined && value !== "") {
      throw new Error("E2E refuses inherited libpq configuration")
    }
  }
}

function validateDatabaseParameters(parameters) {
  if (!parameters || parameters.host !== "127.0.0.1" || String(parameters.port) !== "5432" ||
      parameters.database !== "rl_e2e_checkout_tests_3") {
    throw new Error("E2E refuses a database outside this lane")
  }
}

function validateDatabaseUrl(value) {
  let url
  try { url = new URL(value) } catch { throw new Error("E2E refuses a database outside this lane") }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.search || url.hash) {
    throw new Error("E2E refuses a database outside this lane")
  }
  validateDatabaseParameters({ host: url.hostname, port: url.port, database: url.pathname.slice(1) })
  return url.href
}

function nativeDatabaseOptions(env) {
  rejectLibpqOverrides(env)
  const connectionString = validateDatabaseUrl(env.DATABASE_URL)
  // No libpq defaults, service files, shell preload, home config or inherited credentials.
  const nativeEnv = {}
  for (const key of ["PATH", "LANG", "LC_ALL", "TZ"]) {
    if (env[key] !== undefined) nativeEnv[key] = env[key]
  }
  return { connectionString, env: nativeEnv }
}

function databaseChildEnvironment(env) {
  rejectLibpqOverrides(env)
  validateDatabaseUrl(env.DATABASE_URL)
  const preload = require.resolve("./no-egress.cjs")
  return { ...env, NODE_OPTIONS: `--require ${preload}` }
}

function validateNativeLaunch(command, args, options) {
  if (!["pg_dump", "psql"].includes(path.basename(String(command)))) return
  const env = options?.env || process.env
  rejectLibpqOverrides(env)
  if (Object.keys(env).some((key) => !["PATH", "LANG", "LC_ALL", "TZ"].includes(key))) {
    throw new Error("E2E native database needs a sanitized environment")
  }
  // Refuse implicit databases and extra connection arguments which libpq could prioritize.
  if (!Array.isArray(args) || args[0] !== "--dbname") throw new Error("E2E native database needs an explicit validated URL")
  validateDatabaseUrl(args[1])
  const rest = args.slice(2)
  if (path.basename(command) === "pg_dump") {
    if (rest.length !== 0 && !(rest.length === 3 && rest[0] === "-Fc" && rest[1] === "--file")) {
      throw new Error("E2E refuses native database connection overrides")
    }
  } else {
    // The suite has no psql script. Startup files and stdin can issue unvalidated reconnects.
    if (rest.length !== 1 || rest[0] !== "--no-psqlrc") throw new Error("E2E refuses psql startup or connection overrides")
    if (options?.stdio !== "ignore" && options?.stdio?.[0] !== "ignore") throw new Error("E2E refuses psql stdin")
  }
  if (options?.shell) throw new Error("E2E refuses shell database clients")
}

const patched = new WeakSet()
let installed = false
function installDatabaseGuards() {
  if (installed) return
  installed = true
  const load = Module._load
  Module._load = function (name, ...args) {
    if (name === "pg-native") throw new Error("E2E refuses native pg clients")
    const loaded = load.call(this, name, ...args)
    const isPg = name === "pg" || name.startsWith("pg/") || /[/\\]pg[/\\]/.test(name)
    const Client = isPg && (loaded?.Client || (typeof loaded === "function" && loaded.prototype?.connect ? loaded : null))
    if (Client && !patched.has(Client)) {
      const connect = Client.prototype.connect
      Client.prototype.connect = function (...connectArgs) {
        rejectLibpqOverrides(process.env)
        // Inspect the parsed configuration on this client, including config-file and pool overrides.
        validateDatabaseParameters(this.connectionParameters)
        validateDatabaseParameters({ host: this.host, port: this.port, database: this.database })
        return connect.apply(this, connectArgs)
      }
      patched.add(Client)
    }
    return loaded
  }
  for (const method of ["execFileSync", "execFile", "spawnSync", "spawn"]) {
    const original = childProcess[method]
    childProcess[method] = function (command, args, options, ...rest) {
      validateNativeLaunch(command, args, options)
      return original.call(this, command, args, options, ...rest)
    }
  }
}

module.exports = { rejectLibpqOverrides, validateDatabaseUrl, validateDatabaseParameters, nativeDatabaseOptions, databaseChildEnvironment, installDatabaseGuards }
