#!/usr/bin/env node
/**
 * The Rapid Fire ship gate. One command, fails fast, prints a clear summary.
 *
 *   npm run verify                  backend tsc, backend lint, backend unit tests, storefront tsc, storefront lint
 *   npm run verify -- --full        adds the storefront production build (private NEXT_DIST_DIR, removed after)
 *   npm run verify -- --full --backend-build
 *                                   also runs `medusa build` (DELETES apps/backend/.medusa, which the running
 *                                   dev server and the backend typecheck read: only use it in a worktree or CI)
 *   npm run verify -- --integration
 *                                   also runs real-database specs for the erasure writer guard: the real cart,
 *                                   customer-address and order workflows through the booted application
 *                                   (integration-tests/http; the Medusa test runner CREATES and later DROPS the database
 *                                   `${DB_TEMP_NAME}_http`) and the real cart, customer and order module services
 *                                   (integration-tests/modules/*-writer-guard; each in the default schema of its own
 *                                   database `${DB_TEMP_NAME}_cart|_customer|_order`, created by the runner and dropped here). Needs
 *                                   DB_TEMP_NAME (never hard-coded) and DB_USERNAME/DB_PASSWORD when the role is not the
 *                                   OS user. The run stops at once when DB_TEMP_NAME is unset
 *   npm run verify -- --keep-going  run every stage even after a failure (default is fail fast)
 *   npm run verify -- --only tsc    run only stages whose name contains the text
 *   npm run verify -- --list        print the stages and exit
 *
 * Binaries come from the repo root node_modules/.bin so the gate works even when npm workspaces
 * misbehave (the storefront and backend each resolve their own copies badly on this machine).
 * Never prints the environment. Never touches port 9000 or the running dev servers.
 */
import { spawn } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const BIN = path.join(ROOT, "node_modules", ".bin")
const BACKEND = path.join(ROOT, "apps", "backend")
const STOREFRONT = path.join(ROOT, "apps", "storefront")

const argv = process.argv.slice(2)
const has = (f) => argv.includes(f)
const valueOf = (f) => {
  const i = argv.indexOf(f)
  return i >= 0 ? argv[i + 1] : undefined
}
const FULL = has("--full")
const BACKEND_BUILD = has("--backend-build")
const INTEGRATION = has("--integration")
const KEEP_GOING = has("--keep-going")
const ONLY = valueOf("--only")

const bin = (name) => path.join(BIN, name)
const withNodeOptions = (extra) => `${process.env.NODE_OPTIONS ?? ""} ${extra}`.trim()

// A private build directory inside apps/storefront (Next resolves distDir against the app root).
// `**/.next-*/` is already gitignored. Removed in finally and on signals.
const BUILD_DIR_NAME = `.next-verify-${process.pid}`
const BUILD_DIR = path.join(STOREFRONT, BUILD_DIR_NAME)

/** @type {Array<{name:string, cwd:string, cmd:string, args:string[], env?:Record<string,string>, group:string, timeoutMs?:number, full?:boolean, opt?:boolean, integration?:boolean}>} */
const STAGES = [
  {
    name: "backend typecheck",
    group: "backend",
    cwd: BACKEND,
    cmd: bin("tsc"),
    args: ["--noEmit", "-p", "tsconfig.json"],
  },
  {
    name: "backend lint",
    group: "backend",
    cwd: BACKEND,
    cmd: bin("medusa"),
    args: ["lint"],
  },
  {
    name: "backend unit tests",
    group: "backend",
    cwd: BACKEND,
    cmd: bin("jest"),
    // Parallel workers (--runInBand took over 15 minutes on a loaded machine). The worker count and the per-worker
    // memory limit come from apps/backend/jest.config.js, the same settings `npm run test:unit` uses.
    args: ["--silent", "--forceExit"],
    env: {
      TEST_TYPE: "unit",
      NODE_OPTIONS: withNodeOptions("--experimental-vm-modules"),
    },
    // 571 suites / ~10,400 tests (10,394 in the last full run, plus 5): 675 s alone on a 12-core machine, about
    // 1,520 s beside another full run; over 15 minutes on the shared build server (one suite alone took 550 s under load).
    timeoutMs: 45 * 60_000,
  },
  {
    // The real application and the real updateCartWorkflow (shipping address with and without a phone, and the
    // erased-customer refusal), no mocks of any update or list call.
    name: "backend workflow integration",
    group: "backend",
    cwd: BACKEND,
    cmd: bin("jest"),
    args: ["--runInBand", "--forceExit", "integration-tests/http"],
    env: {
      TEST_TYPE: "integration:http",
      // The http runner creates this database and drops it afterwards. It must not be the module stage's database
      // (the module specs derive their own names), so it gets its own derived name.
      ...(process.env.DB_TEMP_NAME ? { DB_TEMP_NAME: `${process.env.DB_TEMP_NAME}_http` } : {}),
      NODE_OPTIONS: withNodeOptions("--experimental-vm-modules"),
    },
    timeoutMs: 15 * 60_000,
    integration: true,
  },
  {
    // Runs the erasure writer guard against the real cart, customer and order module services with every call shape
    // core-flows uses on them.
    name: "backend module-writer integration",
    group: "backend",
    cwd: BACKEND,
    cmd: bin("jest"),
    args: ["--runInBand", "--forceExit", "writer-guard"],
    env: {
      TEST_TYPE: "integration:modules",
      NODE_OPTIONS: withNodeOptions("--experimental-vm-modules"),
    },
    timeoutMs: 10 * 60_000,
    integration: true,
  },
  {
    name: "storefront typecheck",
    group: "storefront",
    cwd: STOREFRONT,
    cmd: bin("tsc"),
    args: ["--noEmit"],
  },
  {
    // Pure storefront modules (SEO builders, content, CSP). Jest here is SWC-only; the typecheck stage covers types.
    name: "storefront unit tests",
    group: "storefront",
    cwd: STOREFRONT,
    cmd: bin("jest"),
    args: ["--silent", "--runInBand", "--forceExit"],
  },
  {
    name: "redirect walker unit tests",
    group: "storefront",
    cwd: STOREFRONT,
    cmd: process.execPath,
    args: ["--test", "scripts/__tests__/verify-old-site-redirects.test.mjs"],
  },
  {
    // Tests of the browser-test kit itself (apps/storefront/e2e); no browser, database or service. A change of the kit
    // broke 60 of them unnoticed while nothing ran them here.
    name: "storefront browser-test kit",
    group: "storefront",
    cwd: STOREFRONT,
    cmd: process.execPath,
    args: [
      "--test",
      "--test-concurrency=1",
      ...fs.readdirSync(path.join(STOREFRONT, "e2e")).filter((f) => f.endsWith(".test.cjs")).map((f) => `e2e/${f}`),
      "e2e/mobile/harness.test.cjs",
      "e2e/mobile/responsive-dom.test.cjs",
    ],
  },
  {
    name: "storefront lint",
    group: "storefront",
    cwd: STOREFRONT,
    cmd: bin("next"),
    args: ["lint"],
  },
  {
    name: "storefront build",
    group: "storefront",
    cwd: STOREFRONT,
    // `npm run build` preloads scripts/one-react.cjs (React 18 root pin vs React 19 storefront).
    cmd: "npm",
    args: ["run", "build"],
    env: { NEXT_DIST_DIR: BUILD_DIR_NAME, NEXT_TELEMETRY_DISABLED: "1" },
    timeoutMs: 15 * 60_000,
    full: true,
  },
  {
    name: "storefront single-hop redirect walk",
    group: "storefront",
    cwd: STOREFRONT,
    cmd: process.execPath,
    args: ["scripts/verify-old-site-redirects.mjs", `http://127.0.0.1:${process.env.LANE_STOREFRONT_PORT ?? "12011"}`, "--built", BUILD_DIR_NAME],
    timeoutMs: 30 * 60_000,
    full: true,
  },
  {
    name: "backend build (medusa build)",
    group: "backend",
    cwd: BACKEND,
    cmd: bin("medusa"),
    args: ["build"],
    timeoutMs: 10 * 60_000,
    full: true,
    opt: true,
  },
]

if (INTEGRATION && !process.env.DB_TEMP_NAME && !has("--list")) {
  console.error("verify --integration needs DB_TEMP_NAME (the name of a disposable database the test runner may create and drop).")
  process.exit(1)
}

function selected() {
  const allowed = (s) => (s.integration ? INTEGRATION : true) && (!s.opt || BACKEND_BUILD)
  let list = STAGES.filter((s) => allowed(s) && (s.opt || !s.full || FULL))
  if (ONLY) list = STAGES.filter((s) => s.name.includes(ONLY) && allowed(s))
  return list
}

if (has("--list")) {
  for (const s of selected()) console.log(`${s.name}   (${path.relative(ROOT, s.cwd)}: ${path.basename(s.cmd)} ${s.args.join(" ")})`)
  process.exit(0)
}

function fmt(ms) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}

const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "rf-verify-"))

function run(stage) {
  return new Promise((resolve) => {
    const started = Date.now()
    const logFile = path.join(logDir, stage.name.replace(/[^a-z0-9]+/gi, "-") + ".log")
    const out = fs.openSync(logFile, "w")
    let timedOut = false
    const child = spawn(stage.cmd, stage.args, {
      cwd: stage.cwd,
      env: { ...process.env, CI: process.env.CI ?? "1", ...(stage.env ?? {}) },
      stdio: ["ignore", out, out],
    })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGTERM")
    }, stage.timeoutMs ?? 5 * 60_000)
    child.on("error", (err) => {
      clearTimeout(timer)
      fs.writeSync(out, `failed to start: ${err.message}\n`)
      fs.closeSync(out)
      resolve({ stage, ok: false, code: -1, ms: Date.now() - started, logFile, note: "could not start" })
    })
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      try {
        fs.closeSync(out)
      } catch {}
      resolve({
        stage,
        ok: code === 0,
        code,
        ms: Date.now() - started,
        logFile,
        note: timedOut ? "timed out" : signal ? `signal ${signal}` : "",
      })
    })
  })
}

function tail(file, lines = 40) {
  try {
    const text = fs.readFileSync(file, "utf8").trimEnd().split("\n")
    return text.slice(-lines).join("\n")
  } catch {
    return "(no output captured)"
  }
}

// Next rewrites tsconfig.json (include list) and next-env.d.ts during a build with a custom distDir.
// Put them back byte for byte so the gate leaves tracked files alone.
const guarded = ["tsconfig.json", "next-env.d.ts"].map((f) => path.join(STOREFRONT, f))
const snapshots = new Map()
let catalogStub
function snapshot() {
  for (const f of guarded) if (fs.existsSync(f)) snapshots.set(f, fs.readFileSync(f))
}
function restore() {
  for (const [f, buf] of snapshots) {
    try {
      if (!fs.readFileSync(f).equals(buf)) fs.writeFileSync(f, buf)
    } catch {}
  }
}
function cleanup() {
  try {
    fs.rmSync(BUILD_DIR, { recursive: true, force: true })
  } catch {}
  restore()
}
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    cleanup()
    void catalogStub?.close()
    process.exit(130)
  })
}

const stages = selected()
if (stages.length === 0) {
  console.error(`verify: no stage matches --only ${ONLY}`)
  process.exit(2)
}
const missing = [...new Set(stages.map((s) => s.cmd).filter((c) => path.isAbsolute(c) && !fs.existsSync(c)))]
if (missing.length) {
  console.error("verify: missing binaries (run `npm ci` at the repo root):")
  for (const m of missing) console.error("  " + path.relative(ROOT, m))
  process.exit(2)
}

if (stages.some((s) => s.integration) && !process.env.DB_TEMP_NAME) {
  console.error("verify: --integration needs DB_TEMP_NAME (a base name: the http specs use `<name>_http`, the module specs `<name>_cart|_customer|_order`; the runners create them and verify drops them)")
  process.exit(2)
}

// The runners CREATE and DROP every derived database, and verify drops the module ones itself: refuse any base name
// that is not a throwaway rf_itest_ name, or whose derived names include the application database, before any stage.
const integrationDbRule = createRequire(import.meta.url)(path.join(BACKEND, "integration-tests/http-env.js"))
if (stages.some((s) => s.integration)) {
  const { problems } = integrationDbRule.verifyIntegrationDbNames(process.env.DB_TEMP_NAME, process.env, BACKEND)
  if (problems.length) {
    console.error(`verify: refused DB_TEMP_NAME, nothing was created or dropped:\n  ${problems.join("\n  ")}`)
    process.exit(2)
  }
}

/** The module runner creates its databases (ensureDatabase) but never drops them. */
async function dropModuleDatabases() {
  try {
    const names = ["cart", "customer", "order"].map((m) => `${process.env.DB_TEMP_NAME}_${m}`)
    const refused = names.map((n) => integrationDbRule.tempDbNameProblem(n, process.env, BACKEND)).filter(Boolean)
    if (refused.length) {
      console.error(`verify: not dropping the module test databases: ${refused.join("; ")}`)
      return
    }
    const { Client } = createRequire(import.meta.url)("pg")
    const c = new Client({
      host: process.env.DB_HOST || "127.0.0.1",
      port: Number(process.env.DB_PORT || 5432),
      user: process.env.DB_USERNAME || os.userInfo().username,
      password: process.env.DB_PASSWORD || undefined,
      database: "postgres",
    })
    await c.connect()
    for (const n of names) await c.query(`DROP DATABASE IF EXISTS "${n}"`)
    await c.end()
  } catch (e) {
    console.error(`verify: could not drop the module test databases (${e.message}); drop ${process.env.DB_TEMP_NAME}_cart|_customer|_order by hand`)
  }
}

snapshot()
const results = []
const t0 = Date.now()
console.log(`Rapid Fire verify${FULL ? " --full" : ""}: ${stages.length} stages${KEEP_GOING ? " (keep going)" : " (fail fast)"}`)

try {
  for (const stage of stages) {
    process.stdout.write(`  ${stage.name} ... `)
    // The build and walk share one local catalog, including prerendered data.
    // Override every backend URL so env files cannot route verification to a real service.
    const usesCatalog = ["storefront build", "storefront single-hop redirect walk"].includes(stage.name)
    let r
    try {
      if (usesCatalog) {
        const { startRedirectCatalogStub } = await import("../apps/storefront/scripts/redirect-catalog-stub.mjs")
        catalogStub ??= await startRedirectCatalogStub()
        stage.env = { ...stage.env, ...catalogStub.env }
      }
      r = await run(stage)
      if (usesCatalog) catalogStub.assertHandled()
    } catch (error) {
      r ??= { stage, ms: 0, logFile: path.join(logDir, "catalog-stub.log"), note: "catalog stub" }
      fs.appendFileSync(r.logFile, `${error.message}\n`)
      r.ok = false
      r.code = 1
    }
    results.push(r)
    console.log(r.ok ? `ok (${fmt(r.ms)})` : `FAILED (exit ${r.code}${r.note ? ", " + r.note : ""}, ${fmt(r.ms)})`)
    if (!r.ok) {
      console.log(`\n--- last lines of ${stage.name} ---`)
      console.log(tail(r.logFile))
      console.log(`--- full log: ${r.logFile} ---\n`)
      if (!KEEP_GOING) break
    }
  }
} finally {
  await catalogStub?.close()
  cleanup()
  if (stages.some((s) => s.integration) && process.env.DB_TEMP_NAME) await dropModuleDatabases()
}

const failed = results.filter((r) => !r.ok)
const notRun = stages.filter((s) => !results.some((r) => r.stage === s))
console.log("\nSummary")
for (const r of results) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.stage.name}  ${fmt(r.ms)}`)
for (const s of notRun) console.log(`  SKIP  ${s.name}  (not run after a failure)`)
console.log(`\n${failed.length === 0 ? "VERIFY GREEN" : "VERIFY RED"} in ${fmt(Date.now() - t0)}`)
if (failed.length === 0) {
  console.log(
    FULL
      ? "Still owed by hand: browser check at 375 and 1440 (light and dark, axe), reviewer pass for money/stock/auth/privacy, checkout end to end if checkout changed."
      : "Not covered by this run: the storefront production build (--full), the browser check, the reviewer pass."
  )
}
process.exit(failed.length === 0 ? 0 : 1)
