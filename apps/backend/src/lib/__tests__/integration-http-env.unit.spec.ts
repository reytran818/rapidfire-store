import fs from "fs"
import path from "path"

// eslint-disable-next-line @typescript-eslint/no-var-requires
const env = require("../../../integration-tests/http-env")

describe("integration:http database environment", () => {
  it("treats loopback addresses as local and anything else as remote", () => {
    for (const h of ["127.0.0.1", "::1", "[::1]"]) expect(env.isLoopbackIp(h)).toBe(true)
    // Only the exact loopback addresses: localhost resolves to 127.0.0.1 or ::1, never to another 127.x address.
    for (const h of ["127.0.0.2", "127.1.2.3", "::2", "localhost", "db.example.com", "10.0.0.5", "", undefined]) {
      expect(env.isLoopbackIp(h)).toBe(false)
    }
  })

  it("maps a loopback DB_HOST to localhost so the runner does not force SSL on a local server", () => {
    expect(env.normalizeDbHost({ DB_HOST: "127.0.0.1" })).toEqual({ host: "localhost", changed: true })
    expect(env.normalizeDbHost({ DB_HOST: "::1" })).toEqual({ host: "localhost", changed: true })
    expect(env.normalizeDbHost({ DB_HOST: "[::1]" })).toEqual({ host: "localhost", changed: true })
    expect(env.normalizeDbHost({ DB_HOST: "127.0.0.2" })).toEqual({ host: "127.0.0.2", changed: false })
    expect(env.normalizeDbHost({ DB_HOST: "db.example.com" })).toEqual({ host: "db.example.com", changed: false })
    expect(env.normalizeDbHost({})).toEqual({ host: "localhost", changed: false })
  })

  it("matches the runner's SSL rule: SSL unless the database URL contains localhost", () => {
    expect(env.runnerUsesSsl("postgres://u@localhost:5432/x")).toBe(false)
    expect(env.runnerUsesSsl("postgres://u@127.0.0.1:5432/x")).toBe(true)
  })

  it("limits the runner's cancel and terminate queries to client backends", () => {
    const cancel = `SELECT pg_cancel_backend(pid)
     FROM pg_stat_activity
     WHERE datname = $1
     AND pid <> pg_backend_pid();`
    const out = env.restrictSignalQuery(cancel)
    expect(out).toContain("backend_type = 'client backend'")
    expect(out).toContain("pg_cancel_backend(pid)")
    expect(out.trim().endsWith(";")).toBe(true)
    expect(env.restrictSignalQuery("select 1")).toBe("select 1")
    // Applying it twice changes nothing more.
    expect(env.restrictSignalQuery(out)).toBe(out)
  })

  it("still matches both signal queries in the installed Medusa test runner (recheck on upgrade)", () => {
    const file = require.resolve("@medusajs/test-utils/dist/medusa-test-runner-utils/postgres-template.js")
    const src = fs.readFileSync(file, "utf8")
    const queries = [...src.matchAll(/`(SELECT pg_(?:cancel|terminate)_backend\(pid\)[\s\S]*?)`/g)].map((m) => m[1])
    expect(queries.map((q) => /pg_(cancel|terminate)/.exec(q)![1]).sort()).toEqual(["cancel", "terminate"])
    for (const q of queries) expect(env.restrictSignalQuery(q)).not.toBe(q)
    // The SSL rule the runner applies (config.js): SSL off only for a URL that contains "localhost".
    const config = fs.readFileSync(path.join(path.dirname(file), "config.js"), "utf8")
    expect(config).toContain('override.clientUrl.includes("localhost")')
  })

  it("patches the same pg copy the runner uses (http-setup.js requires it from the backend)", () => {
    const testUtils = path.dirname(require.resolve("@medusajs/test-utils/package.json"))
    expect(require.resolve("@medusajs/framework/pg", { paths: [testUtils] })).toBe(require.resolve("@medusajs/framework/pg"))
  })
})

describe("integration database name rule", () => {
  let dir = ""
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "rf-itest-env-"))
  })
  afterAll(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  it("accepts only rf_itest_ names in lower case letters, digits and underscores", () => {
    expect(env.tempDbNameProblem("rf_itest_lane_http", {}, dir)).toBeNull()
    for (const bad of [undefined, "", "not_allowed_name", "rapidfire_medusa", "rf_itest_", "RF_ITEST_x", "rf_itest_x-template", "rf_itest_x;drop", 'rf_itest_x"', "xrf_itest_y"]) {
      expect(env.tempDbNameProblem(bad, {}, dir)).toMatch(/rf_itest_/)
    }
  })

  it("refuses the application database named by DATABASE_URL or DB_NAME", () => {
    expect(env.tempDbNameProblem("rf_itest_app", { DATABASE_URL: "postgres://u@localhost:5432/rf_itest_app?sslmode=disable" }, dir)).toMatch(/application database/)
    expect(env.tempDbNameProblem("rf_itest_app", { DB_NAME: "rf_itest_app" }, dir)).toMatch(/application database/)
    expect(env.tempDbNameProblem("rf_itest_other", { DB_NAME: "rf_itest_app" }, dir)).toBeNull()
  })

  it("also reads DATABASE_URL and DB_NAME from .env.test and .env in the backend folder", () => {
    fs.writeFileSync(path.join(dir, ".env.test"), "DB_NAME=rf_itest_from_test\n")
    fs.writeFileSync(path.join(dir, ".env"), "DATABASE_URL=postgres://u:p@127.0.0.1:5432/rf_itest_from_env\n")
    expect(env.tempDbNameProblem("rf_itest_from_test", {}, dir)).toMatch(/application database/)
    expect(env.tempDbNameProblem("rf_itest_from_env", {}, dir)).toMatch(/application database/)
  })

  it("refuses a name whose template copy (<name>-template, created and dropped by the runner) is the application database", () => {
    const appEnv = { DATABASE_URL: "postgres://u@localhost:5432/rf_itest_a_http-template" }
    expect(env.tempDbNameProblem("rf_itest_a_http", appEnv, dir)).toMatch(/rf_itest_a_http-template.*application database/)
    expect(env.verifyIntegrationDbNames("rf_itest_a", appEnv, dir).problems.join()).toMatch(/rf_itest_a_http-template/)
    expect(env.tempDbNameProblem("rf_itest_a_cart", appEnv, dir)).toBeNull()
  })

  it("sees DATABASE_URL after variable expansion, as the application's own env loader does", () => {
    const sub = fs.mkdtempSync(path.join(dir, "expand-"))
    fs.writeFileSync(path.join(sub, ".env"), "PG_NAME=rf_itest_expanded\nDATABASE_URL=postgres://u@localhost:5432/${PG_NAME}\nDB_NAME=${SHELL_DB}\n")
    expect(env.tempDbNameProblem("rf_itest_expanded", {}, sub)).toMatch(/application database/)
    // A variable from the shell is expanded too.
    expect(env.tempDbNameProblem("rf_itest_from_shell", { SHELL_DB: "rf_itest_from_shell" }, sub)).toMatch(/application database/)
    expect(env.tempDbNameProblem("rf_itest_other", {}, sub)).toBeNull()
    // A value still holding "${" after expansion (an unknown variable left literal by an escape) names no database
    // we can compare against, so it is refused.
    fs.writeFileSync(path.join(sub, ".env"), "DATABASE_URL=postgres://u@localhost:5432/\\${UNKNOWN}\n")
    expect(env.tempDbNameProblem("rf_itest_other", {}, sub)).toMatch(/unexpanded/)
  })

  it("refuses a name that any application database name starts with (independent of the derived-name list)", () => {
    // A future spec may derive a new name (for example `${DB_TEMP_NAME}_payment`) that moduleIntegrationDbNames does not
    // list yet; the base name is refused whenever an application database could be such a derived name.
    expect(env.tempDbNameProblem("rf_itest_lane", { DB_NAME: "rf_itest_lane_payment" }, dir)).toMatch(/starts with/)
    expect(env.tempDbNameProblem("rf_itest_lane", { DATABASE_URL: "postgres://u@localhost:5432/rf_itest_lanex" }, dir)).toMatch(/starts with/)
    expect(env.verifyIntegrationDbNames("rf_itest_lane", { DB_NAME: "rf_itest_lane_new" }, dir).problems.join()).toMatch(/rf_itest_lane_new/)
    // Unrelated names and names the application name is only a prefix of stay allowed.
    expect(env.tempDbNameProblem("rf_itest_lane", { DB_NAME: "rf_itest_lan" }, dir)).toBeNull()
    expect(env.tempDbNameProblem("rf_itest_lane", { DB_NAME: "rf_itest_other_lane" }, dir)).toBeNull()
    expect(env.tempDbNameProblem("rf_itest_lane", { DB_NAME: "rapidfire_medusa" }, dir)).toBeNull()
  })

  it("checks every database verify derives from a base name", () => {
    expect(env.verifyIntegrationDbNames("rf_itest_lane", {}, dir)).toEqual({
      names: ["rf_itest_lane_http", "rf_itest_lane_cart", "rf_itest_lane_customer", "rf_itest_lane_order"],
      problems: [],
    })
    expect(env.verifyIntegrationDbNames("not_allowed_name", {}, dir).problems.length).toBeGreaterThan(0)
    expect(env.verifyIntegrationDbNames("rf_itest_lane", { DB_NAME: "rf_itest_lane_cart" }, dir).problems.join()).toMatch(/rf_itest_lane_cart/)
  })

  it("verify.mjs uses the shared rule before any stage runs and before its own DROP", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../../../../tools/verify.mjs"), "utf8")
    expect(src).toContain("verifyIntegrationDbNames")
    const check = src.indexOf("verifyIntegrationDbNames(")
    expect(check).toBeGreaterThan(0)
    expect(check).toBeLessThan(src.indexOf("for (const stage of stages)"))
    const drop = src.slice(src.indexOf("async function dropModuleDatabases"))
    expect(drop.indexOf("tempDbNameProblem(")).toBeGreaterThan(0)
    expect(drop.indexOf("tempDbNameProblem(")).toBeLessThan(drop.indexOf("DROP DATABASE"))
  })
})

describe("integration:http preflight", () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env = { ...saved }
    jest.resetModules()
  })

  async function runPreflight(dbTempName: string) {
    const constructed: unknown[] = []
    jest.resetModules()
    jest.doMock("pg", () => ({
      Client: class {
        constructor(o: unknown) {
          constructed.push(o)
        }
        connect() {
          return Promise.resolve()
        }
        query() {
          return Promise.resolve({ rows: [{ can_create: true }] })
        }
        end() {
          return Promise.resolve()
        }
      },
    }))
    process.env.DB_TEMP_NAME = dbTempName
    process.env.DB_NAME = "rf_itest_appdb"
    const preflight = require("../../../integration-tests/http-preflight")
    let error: Error | undefined
    await preflight().catch((e: Error) => (error = e))
    return { constructed, error }
  }

  it("refuses a name outside rf_itest_ before opening any connection", async () => {
    const { constructed, error } = await runPreflight("not_allowed_name")
    expect(error?.message).toMatch(/rf_itest_/)
    expect(constructed).toHaveLength(0)
  })

  it("refuses the application database before opening any connection", async () => {
    const { constructed, error } = await runPreflight("rf_itest_appdb")
    expect(error?.message).toMatch(/application database/)
    expect(constructed).toHaveLength(0)
  })

  it("refuses a name any application database starts with before opening any connection", async () => {
    const { constructed, error } = await runPreflight("rf_itest_app")
    expect(error?.message).toMatch(/starts with/)
    expect(constructed).toHaveLength(0)
  })

  it("connects to the waiting room without SSL, exactly as the runner does", async () => {
    process.env.DB_HOST = "db.example.com"
    const { constructed, error } = await runPreflight("rf_itest_ok_http")
    expect(error).toBeUndefined()
    expect(constructed).toHaveLength(1)
    expect((constructed[0] as { ssl: unknown }).ssl).toBe(false)
  })

  it("is the jest globalSetup, which Jest runs before any test file (and so before the runner's first statement)", () => {
    const cfg = fs.readFileSync(path.join(__dirname, "../../../jest.config.js"), "utf8")
    expect(cfg).toContain('module.exports.globalSetup = "./integration-tests/http-preflight.js"')
  })
})

describe("integration:http suites start without the database of the suite before", () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env = { ...saved }
    jest.dontMock("@medusajs/framework/pg")
    jest.resetModules()
  })

  async function run(dbTempName: string, refused = "") {
    const calls: string[] = []
    jest.resetModules()
    jest.doMock("@medusajs/framework/pg", () => ({
      Client: class {
        async connect() { calls.push("connect") }
        async query(text: string, values: string[] = []) {
          calls.push([text, ...values].join(" <- "))
          if (refused && text.startsWith(refused)) throw new Error("refused")
        }
        async end() { calls.push("end") }
      },
    }))
    process.env.DB_TEMP_NAME = dbTempName
    process.env.DB_NAME = "rf_itest_appdb"
    const { dropLeftoverDatabase } = require("../../../integration-tests/http-fresh-database")
    const error = await dropLeftoverDatabase().then(() => undefined, (e: Error) => e)
    return { calls, error }
  }

  const ENDS = "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend' <- "
  const calls = ["connect", ...["rf_itest_ok_http", "rf_itest_ok_http-template"].flatMap((db) => [
    `ALTER DATABASE "${db}" WITH ALLOW_CONNECTIONS false`, ENDS + db, `DROP DATABASE IF EXISTS "${db}"`,
  ]), "end"]

  // Never WITH (FORCE): a user without superuser rights may not use it while Postgres is cleaning the database up by itself.
  it("drops the test database and its template, whoever is still connected", async () => {
    expect(await run("rf_itest_ok_http")).toEqual({ error: undefined, calls })
  })

  it("does the same when there is no such database to close first", async () => {
    expect(await run("rf_itest_ok_http", "ALTER DATABASE")).toEqual({ error: undefined, calls })
  })

  it("says so when the database cannot be dropped, and hangs up", async () => {
    const { error, calls } = await run("rf_itest_ok_http", "DROP DATABASE")
    expect(error?.message).toBe("refused")
    expect(calls.at(-1)).toBe("end")
  })

  it.each(["rapidfire_medusa", "rl_lane", "rf_itest_appdb", "rf_itest_app"])("refuses %s before any connection", async (name) => {
    const { calls, error } = await run(name)
    expect(error?.message).toMatch(/rf_itest_|application database/)
    expect(calls).toEqual([])
  })

  it("runs before the hooks of every suite", () => {
    const cfg = fs.readFileSync(path.join(__dirname, "../../../jest.config.js"), "utf8")
    expect(cfg).toContain('module.exports.setupFilesAfterEnv = ["./integration-tests/http-fresh-database.js"]')
  })
})

describe("integration:modules preflight", () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env = { ...saved }
    jest.resetModules()
  })

  async function runModulesPreflight(dbTempName: string | undefined, extra: Record<string, string> = {}) {
    const constructed: unknown[] = []
    jest.resetModules()
    const fake = { Client: class { constructor(o: unknown) { constructed.push(o) } } }
    jest.doMock("pg", () => fake)
    jest.doMock("@medusajs/framework/pg", () => fake)
    if (dbTempName === undefined) delete process.env.DB_TEMP_NAME
    else process.env.DB_TEMP_NAME = dbTempName
    process.env.DB_NAME = "rf_itest_appdb"
    Object.assign(process.env, extra)
    const preflight = require("../../../integration-tests/modules-preflight")
    let error: Error | undefined
    await preflight().catch((e: Error) => (error = e))
    return { constructed, error }
  }

  it("lists every database the project can touch: the base name and the writer-guard names", () => {
    expect(env.moduleIntegrationDbNames("rf_itest_x")).toEqual(["rf_itest_x", "rf_itest_x_cart", "rf_itest_x_customer", "rf_itest_x_order"])
  })

  it("covers every DB_TEMP_NAME-derived name the specs of the project use", () => {
    const root = path.join(__dirname, "../../..")
    const files: string[] = []
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const f = path.join(d, e.name)
        if (e.isDirectory()) walk(f)
        else if (/\.[jt]s$/.test(e.name)) files.push(f)
      }
    }
    for (const m of fs.readdirSync(path.join(root, "src/modules"))) {
      const t = path.join(root, "src/modules", m, "__tests__")
      if (fs.existsSync(t)) walk(t)
    }
    walk(path.join(root, "integration-tests/modules"))
    const allowed = new Set(env.moduleIntegrationDbNames("BASE").map((n: string) => n.replace("BASE", "")))
    const used = new Set<string>()
    for (const f of files) {
      const src = fs.readFileSync(f, "utf8")
      for (const m of src.matchAll(/DB_TEMP_NAME(\}?)([A-Za-z0-9_-]*)/g)) used.add(m[1] ? m[2] : "")
    }
    expect(used.size).toBeGreaterThan(1)
    for (const suffix of used) expect(allowed).toContain(suffix)
  })

  it("refuses an unset DB_TEMP_NAME", async () => {
    const { error, constructed } = await runModulesPreflight(undefined)
    expect(error?.message).toMatch(/DB_TEMP_NAME is not set/)
    expect(constructed).toHaveLength(0)
  })

  it("refuses a name outside rf_itest_ (a lane or real database) before any connection", async () => {
    for (const bad of ["rl_some_lane", "rapidfire_medusa", "rf_itest_X"]) {
      const { error, constructed } = await runModulesPreflight(bad)
      expect(error?.message).toMatch(/rf_itest_/)
      expect(constructed).toHaveLength(0)
    }
  })

  it("refuses when the base or a derived name is the application database", async () => {
    expect((await runModulesPreflight("rf_itest_appdb")).error?.message).toMatch(/application database/)
    expect((await runModulesPreflight("rf_itest_lane", { DB_NAME: "rf_itest_lane_order" })).error?.message).toMatch(/rf_itest_lane_order/)
  })

  it("refuses a base name any application database starts with, even for a derived name not in the list", async () => {
    const { error, constructed } = await runModulesPreflight("rf_itest_lane", { DB_NAME: "rf_itest_lane_payment" })
    expect(error?.message).toMatch(/rf_itest_lane_payment/)
    expect(error?.message).toMatch(/starts with/)
    expect(constructed).toHaveLength(0)
  })

  it("accepts a throwaway name and opens no connection of its own", async () => {
    const { error, constructed } = await runModulesPreflight("rf_itest_lane")
    expect(error).toBeUndefined()
    expect(constructed).toHaveLength(0)
  })

  it("is the jest globalSetup of the integration:modules project", () => {
    const cfg = fs.readFileSync(path.join(__dirname, "../../../jest.config.js"), "utf8")
    const block = cfg.slice(cfg.indexOf('=== "integration:modules"'), cfg.indexOf('=== "unit"'))
    expect(block).toContain('module.exports.globalSetup = "./integration-tests/modules-preflight.js"')
  })
})

describe("integration database recipes in the repository", () => {
  // Every written recipe must name a throwaway rf_itest_ database: a run command that suggests a lane or store
  // database (`DB_TEMP_NAME=<lane db>`) is how a destructive run gets copied. Historical text keeps its original
  // value only on a line that carries, or is followed within three lines by, a dated correction that itself names
  // DB_TEMP_NAME or rf_itest_.
  const repo = path.join(__dirname, "../../../../..")
  const SELF = "apps/backend/src/lib/__tests__/integration-http-env.unit.spec.ts"
  const CORRECTION = /correction:? \(?20\d\d-\d\d-\d\d/i
  const RECIPE_FILE = /\.(md|ts|tsx|js|cjs|mjs|json|sh)$/

  // Variables that point git at another repository, index or object store. The scan must list THIS repository from
  // the computed root, whatever a hook or wrapper exported; the caller's ordinary config (safe.directory) is kept.
  const REPO_LOCATION = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_CEILING_DIRECTORIES", "GIT_PREFIX"]
  function withoutRepoLocation(from: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const out: NodeJS.ProcessEnv = {}
    for (const [k, v] of Object.entries(from)) if (!REPO_LOCATION.includes(k.toUpperCase())) out[k] = v
    return out
  }

  // Files git tracks (works from any folder of a checkout or a worktree). Untracked and ignored files are not
  // part of the repository and are never scanned.
  function gitTrackedFiles(root: string): string[] {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const out: string = require("child_process").execFileSync("git", ["ls-files", "-z"], {
      cwd: root,
      env: withoutRepoLocation(process.env),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    })
    return out.split("\0").filter(Boolean)
  }

  // A git run with nothing inherited from the caller: no GIT_* variable (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE ...),
  // no global or system config, no hooks and no init template, so a test repository can never write elsewhere.
  function cleanGit(cwd: string, args: string[]): string {
    const os = require("os")
    const scrubbed: NodeJS.ProcessEnv = {}
    for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) scrubbed[k] = v
    Object.assign(scrubbed, { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull, GIT_CONFIG_NOSYSTEM: "1", HOME: cwd, XDG_CONFIG_HOME: cwd })
    const pre = ["-c", `core.hooksPath=${os.devNull}`, "-c", "init.defaultBranch=main", "-c", "init.templateDir=", "-c", "core.fsmonitor=false"]
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("child_process").execFileSync("git", [...pre, ...args], { cwd, env: scrubbed, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  }

  // Fallback when git is unavailable: walk the folder, skipping symlinks and anything that cannot be read.
  function walkedFiles(root: string): string[] {
    const out: string[] = []
    const skip = new Set(["node_modules", ".git", ".claude", ".medusa", ".next", "dist", "build", "coverage"])
    const walk = (d: string) => {
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(d, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (skip.has(e.name) || e.name.startsWith(".next") || e.isSymbolicLink()) continue
        const f = path.join(d, e.name)
        if (e.isDirectory()) walk(f)
        else if (e.isFile()) out.push(path.relative(root, f))
      }
    }
    walk(root)
    return out
  }

  // Repository-relative paths (forward slashes) and contents of every recipe file; unreadable files are skipped.
  function recipeFiles(root: string, list: (root: string) => string[] = gitTrackedFiles): { rel: string; src: string }[] {
    let rels: string[]
    try {
      rels = list(root)
    } catch {
      rels = walkedFiles(root)
    }
    const out: { rel: string; src: string }[] = []
    for (const r of rels) {
      const rel = r.split(path.sep).join("/")
      if (!RECIPE_FILE.test(rel)) continue
      try {
        out.push({ rel, src: fs.readFileSync(path.join(root, r), "utf8") })
      } catch {
        // deleted in the working tree, a dangling link or unreadable: nothing to scan
      }
    }
    return out
  }

  // A line is a correction about the database name only when, with every `DB_TEMP_NAME=<value>` removed, it still
  // carries a dated correction and names rf_itest_ (the safe replacement). Removing the values first stops a recipe
  // line, or a neighbouring bad recipe, from excusing itself through its own text.
  function aboutTheName(line: string): boolean {
    const rest = line.replace(/DB_TEMP_NAME=\S*/g, "")
    return CORRECTION.test(rest) && rest.includes("rf_itest_")
  }

  function unsafeRecipes(files: { rel: string; src: string }[]): string[] {
    const bad: string[] = []
    for (const { rel, src } of files) {
      if (rel === SELF || !src.includes("DB_TEMP_NAME=")) continue
      const lines = src.split("\n")
      lines.forEach((line, i) => {
        for (const m of line.matchAll(/DB_TEMP_NAME=(\S*)/g)) {
          const value = m[1].replace(/^["'`]/, "")
          if (value.startsWith("rf_itest_")) continue
          if (lines.slice(i, i + 4).some((l) => aboutTheName(l))) continue
          bad.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`)
        }
      })
    }
    return bad
  }

  it("never suggests a DB_TEMP_NAME value outside rf_itest_", () => {
    expect(unsafeRecipes(recipeFiles(repo))).toEqual([])
  }, 30_000)

  it("excuses an old value only with a nearby dated correction about the database name", () => {
    const recipe = "Run: DB_TEMP_NAME=rl_lane npm run test:integration:modules"
    expect(unsafeRecipes([{ rel: "a.md", src: `${recipe}\nCorrection (2026-12-10): use an rf_itest_ name, DB_TEMP_NAME=rf_itest_lane.` }])).toEqual([])
    expect(unsafeRecipes([{ rel: "a.md", src: `${recipe}\nCorrection (2026-12-10): the payout total was wrong.` }])).toHaveLength(1)
    expect(unsafeRecipes([{ rel: "a.md", src: `${recipe}\n\n\n\nCorrection (2026-12-10): rf_itest_ only.` }])).toHaveLength(1)
  })

  it("does not let a recipe line excuse itself with an unrelated correction on the same line", () => {
    const src = "Correction (2026-12-12): payout totals fixed; rerun with DB_TEMP_NAME=rl_lane npm run test:integration:modules"
    expect(unsafeRecipes([{ rel: "a.md", src }])).toHaveLength(1)
    // A correction whose only rf_itest_ text is the value of DB_TEMP_NAME is not about the name either.
    expect(unsafeRecipes([{ rel: "a.md", src: "Correction (2026-12-12): payouts. DB_TEMP_NAME=rl_lane DB_TEMP_NAME=rf_itest_x npm test" }])).toHaveLength(1)
  })

  it("does not let a neighbouring bad recipe with an unrelated correction excuse either recipe", () => {
    const src = [
      "Run: DB_TEMP_NAME=rl_first npm run test:integration:modules",
      "Correction (2026-12-12): payout totals fixed; rerun with DB_TEMP_NAME=rl_second npm run test:integration:modules",
    ].join("\n")
    expect(unsafeRecipes([{ rel: "a.md", src }])).toHaveLength(2)
  })

  it("still accepts the corrections the repository carries (each names rf_itest_ apart from the value)", () => {
    const evidence = [
      "Command: `DB_USERNAME= DB_PASSWORD= DB_TEMP_NAME=<lane db> npm run test:integration:modules -- staff/__tests__/set-staff-role`",
      "",
      "Correction (2026-12-11): never pass a lane or store database as `DB_TEMP_NAME`; the module runner creates and clears whatever it names. The project now refuses any name outside `rf_itest_`. Rerun as `DB_TEMP_NAME=rf_itest_<lane> npm run test:integration:modules -- staff/__tests__/set-staff-role` and drop that database afterwards. The output below is the original capture.",
    ].join("\n")
    const claude =
      "the integration test (`DB_USERNAME= DB_PASSWORD= DB_TEMP_NAME=rf_itest_<lane> npm run test:integration:modules -- staff/__tests__/set-staff-role`; correction 2026-12-11: this recipe earlier said `DB_TEMP_NAME=<lane db>`, which let the runner create and clear a schema in the lane database; the project's globalSetup now refuses any name outside `rf_itest_`, see AGENTS.md)."
    const upgrading =
      "   throwaway database. Also run `DB_TEMP_NAME=rf_itest_<lane> npm run verify -- --integration` (correction 2026-12-11: this step earlier showed a placeholder base name; verify now refuses any name outside `rf_itest_`) (needs DB_USERNAME and"
    expect(unsafeRecipes([{ rel: "e.md", src: evidence }, { rel: "c.md", src: claude }, { rel: "u.md", src: upgrading }])).toEqual([])
  })

  describe("file listing", () => {
    // Created and removed by hooks, so a run that filters these tests out leaves no folder behind.
    let tmp = ""
    beforeAll(() => {
      tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "rf-recipes-"))
    })
    afterAll(() => {
      if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
    })

    // The temporary-repo case, run alone and again with a hostile git environment.
    function trackedOnlyCase() {
      const root = fs.mkdtempSync(path.join(tmp, "git-"))
      const run = (args: string[]) => cleanGit(root, args)
      run(["init", "-q"])
      fs.writeFileSync(path.join(root, "tracked.md"), "DB_TEMP_NAME=rf_itest_ok npm test\n")
      run(["add", "tracked.md"])
      fs.writeFileSync(path.join(root, "untracked.md"), "DB_TEMP_NAME=rl_lane npm test\n")
      expect(recipeFiles(root).map((f) => f.rel)).toEqual(["tracked.md"])
      expect(unsafeRecipes(recipeFiles(root))).toEqual([])
      // The walk alone would have seen it.
      expect(unsafeRecipes(recipeFiles(root, () => { throw new Error("no git") }))).toHaveLength(1)
    }

    it("scans only files git tracks, so an untracked file with a bad value is ignored", trackedOnlyCase, 30_000)

    it("ignores an inherited GIT_DIR: the other repository's index is untouched and the results are unchanged", () => {
      const other = fs.mkdtempSync(path.join(tmp, "other-"))
      cleanGit(other, ["init", "-q"])
      fs.writeFileSync(path.join(other, "elsewhere.md"), "DB_TEMP_NAME=rf_itest_elsewhere\n")
      cleanGit(other, ["add", "elsewhere.md"])
      const index = path.join(other, ".git", "index")
      const indexBefore = fs.readFileSync(index)
      const listBefore = gitTrackedFiles(repo)
      expect(listBefore).toContain(SELF)
      // The helpers read this process's environment, so variables set here reach them exactly as exported ones would.
      const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE, GIT_INDEX_FILE: process.env.GIT_INDEX_FILE }
      process.env.GIT_DIR = path.join(other, ".git")
      process.env.GIT_WORK_TREE = other
      process.env.GIT_INDEX_FILE = index
      try {
        trackedOnlyCase()
        expect(gitTrackedFiles(repo)).toEqual(listBefore)
        expect(unsafeRecipes(recipeFiles(repo))).toEqual([])
      } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k]
          else process.env[k] = v
        }
      }
      expect(fs.readFileSync(index).equals(indexBefore)).toBe(true)
      expect(cleanGit(other, ["ls-files"]).trim()).toBe("elsewhere.md")
    }, 60_000)

    it("falls back to a walk without git that skips a dangling symlink instead of throwing", () => {
      const root = fs.mkdtempSync(path.join(tmp, "walk-"))
      fs.writeFileSync(path.join(root, "ok.md"), "DB_TEMP_NAME=rf_itest_ok\n")
      fs.symlinkSync(path.join(root, "missing.md"), path.join(root, "dangling.md"))
      const noGit = () => {
        throw new Error("spawn git ENOENT")
      }
      expect(() => recipeFiles(root, noGit)).not.toThrow()
      expect(recipeFiles(root, noGit).map((f) => f.rel)).toEqual(["ok.md"])
    })

    it("also skips a tracked file that is missing from the working tree", () => {
      const root = fs.mkdtempSync(path.join(tmp, "gone-"))
      expect(recipeFiles(root, () => ["gone.md"])).toEqual([])
    })
  })
})
