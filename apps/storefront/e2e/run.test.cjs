const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const { setImmediate } = require("node:timers/promises")

test("runner refuses disabled payments before resolving browser dependencies or starting services", async () => {
  const errors = []
  let resolvedBrowser = false
  let spawned = false
  const environment = [
    "NODE_ENV=development", "DATABASE_URL=postgres://fixture:fixture@127.0.0.1:5432/rl_e2e_checkout_tests_3",
    "REDIS_URL=redis://127.0.0.1:12990/3", "ALLOW_TEST_PAYMENT_PROVIDER=0",
    "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=fixture",
  ].join("\n")
  const localRequire = (name) => {
    if (name === "node:fs") return { existsSync: () => true, readFileSync: () => environment }
    if (name === "node:child_process") return { spawn: () => { spawned = true; throw new Error("Unexpected process") } }
    return require(name)
  }
  localRequire.resolve = () => { resolvedBrowser = true; throw new Error("Missing browser dependency") }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "run.cjs"), "utf8"), {
    require: localRequire, __dirname,
    process: { argv: ["node", "run.cjs"], env: {}, once: () => {}, execPath: "node" },
    console: { error: (message) => errors.push(message) }, setTimeout,
  })
  await setImmediate()
  assert.equal(resolvedBrowser, false)
  assert.equal(spawned, false)
  assert.match(errors[0], /payment provider is disabled/)
})

for (const [app, file] of [
  ["storefront", ".env.development.local"], ["storefront", ".env.local"],
  ["storefront", ".env.development"], ["storefront", ".env"], ["backend", ".env"],
]) {
  for (const [key, value] of Object.entries({
    NEXT_PUBLIC_GA4_ID: "G-TEST1234", NEXT_PUBLIC_CLARITY_ID: "test1234",
    NEXT_PUBLIC_TRACKING_ENABLED: "true", NEXT_PUBLIC_FINGERPRINT_ENABLED: "true",
    NEXT_PUBLIC_META_PIXEL_ID: "123456789", NEXT_PUBLIC_TIKTOK_PIXEL_ID: "TEST12345",
    NEXT_PUBLIC_CONSENT_MODE: "notice", PGHOSTADDR: "192.0.2.1", PGSERVICEFILE: "remote-service", RESEND_API_KEY: "fixture-secret", DOTENV_KEY: "fixture-vault-key",
  })) {
    test(`runner refuses ${key} in ${app} ${file} even when other sources mask it`, async () => {
      const errors = []
      let started = false
      const baseline = [
        "NODE_ENV=development", "DATABASE_URL=postgres://fixture:fixture@127.0.0.1:5432/rl_e2e_checkout_tests_3",
        "REDIS_URL=redis://127.0.0.1:12990/3", "ALLOW_TEST_PAYMENT_PROVIDER=true",
        "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=fixture",
      ].join("\n")
      const files = new Map([
        [path.resolve(__dirname, "../../backend/.env"), baseline],
        [path.resolve(__dirname, "../.env.local"), "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=fixture"],
        [path.resolve(__dirname, "../../", app, file), `${baseline}\n${key}=${value}`],
      ])
      const localRequire = (name) => {
        if (name === "node:fs") return { existsSync: (file) => files.has(file), readFileSync: (file) => files.get(file) }
        if (name === "node:child_process") return { spawn: () => { started = true; throw new Error("Unexpected process") } }
        return require(name)
      }
      localRequire.resolve = () => { started = true; throw new Error("Unexpected browser resolution") }
      vm.runInNewContext(fs.readFileSync(path.join(__dirname, "run.cjs"), "utf8"), {
        require: localRequire, __dirname,
        process: { argv: ["node", "run.cjs"], env: { [key]: "" }, once: () => {}, execPath: "node" },
        console: { error: (message) => errors.push(message) }, setTimeout,
      })
      await setImmediate()
      assert.equal(started, false)
      assert.match(errors[0], /refuses.*(?:tracking|credentials|libpq)/)
      assert.equal(errors[0].includes(value), false)
    })
  }
}

test("safe development files preserve Next precedence in the child environment", async () => {
  let childEnv
  const files = new Map([
    [path.resolve(__dirname, "../../backend/.env"), [
      "DATABASE_URL=postgres://fixture:fixture@127.0.0.1:5432/rl_e2e_checkout_tests_3",
      "REDIS_URL=redis://127.0.0.1:12990/3", "ALLOW_TEST_PAYMENT_PROVIDER=true",
    ].join("\n")],
    [path.resolve(__dirname, "../.env.development.local"), "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=highest\nNEXT_PUBLIC_TRACKING_ENABLED=false"],
    [path.resolve(__dirname, "../.env.local"), "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=local"],
    [path.resolve(__dirname, "../.env.development"), "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=development"],
    [path.resolve(__dirname, "../.env"), "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=base"],
  ])
  const localRequire = (name) => {
    if (name === "node:fs") return { existsSync: (file) => files.has(file), readFileSync: (file) => files.get(file), mkdirSync: () => {} }
    if (name === "node:net") return { createServer: () => ({ once: () => {}, listen(_port, _host, ready) { ready() }, close: (done) => done() }) }
    if (name === "./no-egress.cjs") return {}
    if (name === "./bridge-client.cjs") return { Bridge: class {
      constructor(_root, env) { childEnv = env }
      async call() { throw new Error("Stop before data access") }
      async close() {}
    } }
    if (name === "node:child_process") return { spawn: () => { throw new Error("Unexpected service startup") } }
    return require(name)
  }
  localRequire.resolve = () => "fixture-cli"
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "run.cjs"), "utf8"), {
    require: localRequire, __dirname,
    process: { argv: ["node", "run.cjs"], env: {}, once: () => {}, execPath: "node" },
    console: { error: () => {} }, setTimeout,
  })
  await setImmediate()
  assert.equal(childEnv.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY, "highest")
  assert.equal(childEnv.NEXT_PUBLIC_TRACKING_ENABLED, "false")
  assert.equal(childEnv.NODE_ENV, "development")
})
