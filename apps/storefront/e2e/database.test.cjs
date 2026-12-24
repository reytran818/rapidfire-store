const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const { checkEnvironment } = require("./safety.cjs")
const local = "postgres://fixture:fixture@127.0.0.1:5432/rl_e2e_checkout_tests_3"
const remote = "postgres://fixture:fixture@192.0.2.1:5432/rl_e2e_checkout_tests_3"
const baseline = { NODE_ENV: "development", DATABASE_URL: local, REDIS_URL: "redis://127.0.0.1:12990/3", NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "fixture", ALLOW_TEST_PAYMENT_PROVIDER: "true" }

for (const key of ["PGHOSTADDR", "PGHOST", "PGPORT", "PGDATABASE", "PGSERVICE", "PGSERVICEFILE", "PGSYSCONFDIR", "PGOPTIONS", "PGUSER", "PGPASSWORD", "PGPASSFILE"]) {
  test(`preflight rejects inherited libpq override ${key}`, () => {
    assert.throws(() => checkEnvironment({ ...baseline, [key]: "192.0.2.1" }), /libpq/)
  })
}

// Load the real guard with inert clients. No environment file, database or socket is used.
function guards() {
  const calls = []
  class Client {
    constructor(config) {
      const ConnectionParameters = require("pg/lib/connection-parameters")
      this.connectionParameters = new ConnectionParameters(config)
      Object.assign(this, this.connectionParameters)
    }
    connect() {
      calls.push("pg")
      return "connected"
    }
  }
  const pg = { Client }
  const loader = { _load: () => pg }
  const child = Object.fromEntries(["execFileSync", "execFile", "spawnSync", "spawn"].map((method) => [method, (...args) => {
    calls.push(args)
    return "started"
  }]))
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "database.cjs"), "utf8"), {
    module, URL, require: (name) => name === "node:module" ? loader : name === "node:child_process" ? child : require(name),
    process: { env: {} },
  })
  module.exports.installDatabaseGuards()
  loader._load("pg")
  return { ...module.exports, child, Client, calls }
}

for (const command of ["pg_dump", "psql"]) {
  for (const method of ["execFileSync", "execFile", "spawnSync", "spawn"]) {
    test(`${command} ${method} refuses the actual remote connection string before launch`, () => {
      const g = guards()
      assert.throws(() => g.child[method](command, ["--dbname", remote], { env: {} }), /database outside/)
      assert.equal(g.calls.length, 0)
    })
  }
  test(`${command} refuses inherited hostaddr even with an explicit local URL`, () => {
    const g = guards()
    assert.throws(() => g.child.execFileSync(command, ["--dbname", local], { env: { PGHOSTADDR: "192.0.2.1" } }), /libpq/)
    assert.equal(g.calls.length, 0)
  })
  test(`${command} gets a validated explicit URL and a minimal native environment`, () => {
    const g = guards()
    const options = g.nativeDatabaseOptions({ ...baseline, PATH: "bin", NODE_OPTIONS: "fixture", HOME: "fixture" })
    g.child.execFileSync(command, ["--dbname", options.connectionString, ...(command === "psql" ? ["--no-psqlrc"] : [])], { env: options.env, stdio: "ignore" })
    assert.equal(g.calls.length, 1)
    assert.equal(g.calls[0][1][1], local)
    assert.deepEqual(Object.keys(g.calls[0][2].env), ["PATH"])
  })
}

for (const pathName of ["node pg"]) {
  test(`${pathName} checks resolved pg connection parameters at every connect`, () => {
    const g = guards()
    assert.throws(() => new g.Client({ connectionString: remote }).connect(), /database outside/)
    assert.equal(g.calls.length, 0)
    assert.throws(() => new g.Client({ connectionString: `${local}?host=192.0.2.1` }).connect(), /database outside/)
    assert.throws(() => new g.Client({ host: "127.0.0.1", port: 5432, database: "other" }).connect(), /database outside/)
    const client = new g.Client({ host: "127.0.0.1", port: 5432, database: "rl_e2e_checkout_tests_3" })
    assert.equal(client.connect(), "connected")
    client.connectionParameters.host = "192.0.2.1"
    assert.throws(() => client.connect(), /database outside/)
    assert.equal(g.calls.length, 1)
    client.connectionParameters.host = "127.0.0.1"
    client.connectionParameters.database = "other"
    assert.throws(() => client.connect(), /database outside/)
    client.connectionParameters.database = "rl_e2e_checkout_tests_3"
    client.host = "192.0.2.1"
    assert.throws(() => client.connect(), /database outside/)
  })
}

for (const target of ["backend", "bridge"]) {
  test(`${target} refuses a remote DATABASE_URL before starting the Medusa client`, () => {
    let started = false
    const localRequire = (name) => {
      if (name === "node:child_process") return { spawn: () => {
        started = true
        throw new Error("Unexpected launch")
      } }
      return require(name)
    }
    const module = { exports: {} }
    let source = fs.readFileSync(path.join(__dirname, target === "backend" ? "run.cjs" : "bridge-client.cjs"), "utf8")
    if (target === "backend") source = source.slice(0, source.indexOf('for (const signal')) + "\nmodule.exports = start"
    vm.runInNewContext(source, {
      module, require: localRequire, __dirname, URL,
      process: { env: {}, argv: [], execPath: "node" },
    })
    const launch = (env) => target === "backend" ? module.exports("lane-dev", ["backend"], env) : new module.exports.Bridge("fixture", env)
    assert.throws(() => launch({ ...baseline, DATABASE_URL: remote }), /database outside/)
    assert.throws(() => launch({ ...baseline, PGHOSTADDR: "192.0.2.1" }), /libpq/)
    assert.equal(started, false)
  })
}

test("native clients refuse URL query overrides, duplicate targets, service defaults and unsafe launch environments", () => {
  const g = guards()
  for (const args of [[], ["--dbname", `${local}?hostaddr=192.0.2.1`], ["--dbname", `${local}?service=remote`],
    ["--dbname", local, "--host", "192.0.2.1"], ["--dbname", local, "--dbname", remote]]) {
    assert.throws(() => g.child.execFileSync("pg_dump", args, { env: {} }))
  }
  assert.throws(() => g.child.execFileSync("pg_dump", ["--dbname", local], { env: { LD_PRELOAD: "fixture" } }), /sanitized/)
  assert.throws(() => g.child.execFileSync("pg_dump", ["--dbname", local], { env: {}, shell: true }), /shell/)
  assert.equal(g.calls.length, 0)
})

test("database children always preload the connection guard", () => {
  const { databaseChildEnvironment } = require("./database.cjs")
  const env = databaseChildEnvironment({ ...baseline, NODE_OPTIONS: "--require untrusted-preload" })
  assert.match(env.NODE_OPTIONS, /--require .*no-egress\.cjs/)
  assert.equal(env.DATABASE_URL, local)
  assert.equal(env.NODE_OPTIONS.includes("untrusted-preload"), false)
})

test("psql refuses startup files, stdin reconnects and command scripts", () => {
  const g = guards()
  assert.throws(() => g.child.execFileSync("psql", ["--dbname", local], { env: {}, stdio: "ignore" }), /startup|overrides/)
  assert.throws(() => g.child.execFileSync("psql", ["--dbname", local, "--no-psqlrc"], { env: {} }), /stdin/)
  assert.throws(() => g.child.execFileSync("psql", ["--dbname", local, "--no-psqlrc", "--command", "\\connect remote"], { env: {}, stdio: "ignore" }), /overrides/)
  assert.equal(g.calls.length, 0)
})

test("real preload guards the installed pg client before its underlying connection starts", () => {
  const { spawnSync } = require("node:child_process")
  const script = `
    const assert = require("node:assert/strict")
    const pg = require("pg")
    for (const connectionString of [${JSON.stringify(remote)}, "postgres://fixture:fixture@127.0.0.1:5432/other"]) {
      const client = new pg.Client({ connectionString })
      client.connection.connect = () => { throw new Error("Unexpected underlying connection") }
      assert.throws(() => client.connect(() => {}), /database outside this lane/)
    }
    assert.throws(() => pg.native, /refuses native pg/)
  `
  const result = spawnSync(process.execPath, ["--require", require.resolve("./no-egress.cjs"), "-e", script], {
    cwd: __dirname, env: {}, encoding: "utf8", timeout: 5000,
  })
  assert.equal(result.status, 0, "The installed pg client must refuse before opening a connection")
})
