import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync, existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Readable } from "node:stream"
import ts from "typescript"
import { schemaCoverage, reviewedSchemaRows, REVIEWED_SCHEMA } from "../schema-coverage"
import { MODEL_COVERAGE } from "../model-coverage"
import { RECOVERY_EXPORT_LINKS, SOURCES } from "../inventory"
import { DATA_INVENTORY, CORE_MODEL_COLUMNS, CORE_LINK_COLUMNS, inventoryMarkdown, PLUGIN_MODEL_COLUMNS, PLUGIN_090_MODEL_COLUMNS, PLUGIN_092_MODEL_COLUMNS, PLUGIN_094_MODEL_COLUMNS, PLUGIN_096_MODEL_COLUMNS } from "../table-inventory"

// Plain Node walk, so the test needs no `rg` on the machine. Skips dependency and build folders; hidden entries only on request.
function listFiles(root: string, extensions: string[], options: { hidden?: boolean; ignoreVendored?: boolean } = {}): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!options.hidden && entry.name.startsWith(".")) continue
      if (options.ignoreVendored !== false && ["node_modules", "dist", "static"].includes(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && extensions.some((extension) => entry.name.endsWith(extension))) found.push(path)
    }
  }
  walk(root)
  return found.sort()
}

jest.mock("@medusajs/framework/pg", () => ({
  ...jest.requireActual("@medusajs/framework/pg"),
  Pool: jest.fn(() => { throw new Error("Unit inventory coverage must never connect to a database") }),
}))

let tarShimDirectory: string
const originalPath = process.env.PATH
const originalShimPath = process.env.TAR_SHIM_ORIGINAL_PATH

beforeAll(() => {
  tarShimDirectory = mkdtempSync(join(tmpdir(), "coverage-tar-"))
  writeFileSync(join(tarShimDirectory, "tar"), `#!/usr/bin/env node
const { spawnSync } = require("node:child_process")
const args = process.argv.slice(2)
if (args.some((arg) => /(?<!\\\\)[\\[\\]]/.test(arg))) {
  process.stderr.write("tar: Not found in archive (unescaped bracket pattern)\\n")
  process.exit(1)
}
const result = spawnSync("tar", args, {
  env: { ...process.env, PATH: process.env.TAR_SHIM_ORIGINAL_PATH },
  stdio: "inherit",
})
process.exit(result.status ?? 1)
`, { mode: 0o700 })
  process.env.TAR_SHIM_ORIGINAL_PATH = originalPath
  process.env.PATH = `${tarShimDirectory}:${originalPath}`
})

afterAll(() => {
  if (originalPath === undefined) delete process.env.PATH
  else process.env.PATH = originalPath
  if (originalShimPath === undefined) delete process.env.TAR_SHIM_ORIGINAL_PATH
  else process.env.TAR_SHIM_ORIGINAL_PATH = originalShimPath
  rmSync(tarShimDirectory, { recursive: true, force: true })
})

it("CCPA9: decision identifiers are unique and inventory references cover both parked policies", () => {
  const root = join(__dirname, "../../../../../..")
  const decisions = readFileSync(join(root, "docs/owner-decisions.md"), "utf8")
  // A scope clarification is a reference, not a second primary decision.
  const definitions = [...decisions.matchAll(/^\*\*(DR\d+)\. ([^*]+)\*\*/gm)]
  const ids = definitions.map((match) => match[1])
  expect(ids.length).toBeGreaterThan(0)
  expect(ids).toEqual([...new Set(ids)])
  expect(definitions.find((match) => match[1] === "DR7")?.[2]).toBe("Treatment of valid earned reward money after erasure.")
  expect(definitions.find((match) => match[1] === "DR12")?.[2]).toBe("After-sales, refund and dispute evidence.")
  expect(decisions).toContain("**DR7. Treatment of valid earned reward money after erasure.** Automated deletion remains OFF.")
  expect(decisions).toContain("**DR12. After-sales, refund and dispute evidence.** Keep export/deletion OFF until counsel specifies")
  const inventory = inventoryMarkdown()
  const lastId = Math.max(...ids.map((id) => Number(id.slice(2))))
  expect(inventory).toContain(`DR1-DR${lastId} approval`)
  expect(inventory).toContain(`See owner-decisions DR1-DR${lastId}.`)
  for (const reference of inventory.matchAll(/\bDR(\d+)(?:-DR(\d+))?\b/g)) {
    const first = Number(reference[1])
    const last = Number(reference[2] ?? reference[1])
    expect(last).toBeGreaterThanOrEqual(first)
    for (let id = first; id <= last; id++) expect(ids).toContain(`DR${id}`)
  }
  const rewardsTest = readFileSync(join(__dirname, "financial-boundary.unit.spec.ts"), "utf8")
  expect(rewardsTest).toContain('it.todo("DR7 / R1: after erasure, preserve valid earned rewards')
})

function modelDefinitions(source: string) {
  const ast = ts.createSourceFile("model.ts", source, ts.ScriptTarget.Latest, true)
  const result: Array<{ table: string; columns: string[] }> = []
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "define") {
      const [table, fields] = node.arguments
      if (table && ts.isStringLiteral(table) && fields && ts.isObjectLiteralExpression(fields)) {
        result.push({ table: table.text, columns: fields.properties.map((property) => property.name?.getText(ast).replace(/["']/g, "") ?? "unsupported").sort() })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return result
}

function modelColumns(source: string) { return modelDefinitions(source)[0] ?? null }

describe("personal data model coverage", () => {
  it("grep discovers every module model and requires a reviewed table and column inventory", () => {
    const root = join(__dirname, "../../../modules")
    const files = listFiles(root, [".ts"]).filter((file) => !file.includes("/migrations/") && !file.includes("/__tests__/") && file.includes("/models/"))
    expect(files.length).toBeGreaterThan(40)
    const missing: string[] = []
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      const parsed = modelColumns(text)
      if (!parsed) { missing.push(`Unrecognised model declaration: ${file.split("/modules/")[1]}`); continue }
      const { table, columns } = parsed
      const treatment = MODEL_COVERAGE[table]
      if (!treatment || JSON.stringify([...treatment.columns].sort()) !== JSON.stringify(columns)) missing.push(table)
      if (treatment?.section && !["email_suppressions", "staff_audit", "affiliate_click_days"].includes(treatment.section) && !SOURCES.some((source) => source.section === treatment.section)) missing.push(`${table}: missing handler`)
      if (!treatment?.reason) missing.push(`${table}: missing rationale`)
    }
    expect(missing).toEqual([])
  })

  it("classifies every lifecycle settings column in both model and physical schema inventories", () => {
    const source = readFileSync(join(__dirname, "../../../modules/email-lifecycle/models/lifecycle-setting.ts"), "utf8")
    const { table, columns } = modelColumns(source)!
    const treatment = MODEL_COVERAGE[table]
    expect(treatment.section).toBeNull()
    expect([...treatment.columns].sort()).toEqual(columns)
    const rows = [...columns, "created_at", "updated_at", "deleted_at"].map((column_name) => ({ table_name: table, column_name }))
    expect(schemaCoverage(rows)).toEqual([])
    expect([...REVIEWED_SCHEMA[`public.${table}`].columns].sort()).toEqual(rows.map((row) => row.column_name).sort())
    expect(schemaCoverage([...rows, { table_name: table, column_name: "unreviewed_setting" }])).toEqual([table])
  })

  it("cannot miss personal fields written across lines or through a model helper", () => {
    expect(modelColumns('model.define("new_personal_table", { email: model\n.text(), private_note: helperColumn() })')).toEqual({ table: "new_personal_table", columns: ["email", "private_note"] })
    expect(MODEL_COVERAGE.new_personal_table).toBeUndefined()
  })

  it("every immutable ledger is retained, never row deleted", () => {
    for (const section of ["loyalty_ledger", "affiliate_ledger", "inventory_movements", "cashapp_events"]) {
      expect(SOURCES.find((source) => source.section === section)?.action).toBe("retain")
    }
  })
})


it("requires a documented selector, disclosure, erasure, writer, finance and blocker treatment for every table", () => {
  const doc = readFileSync(join(__dirname, "../../../../../../docs/data-request-inventory.md"), "utf8")
  expect(doc).toBe(inventoryMarkdown())
  for (const [table, treatment] of Object.entries(DATA_INVENTORY)) {
    expect(doc).toContain(`| ${table} |`)
    for (const field of ["find", "disclose", "erase", "writers", "finance", "defer"] as const) expect(treatment[field].length).toBeGreaterThan(10)
  }
  for (const table of Object.keys(MODEL_COVERAGE)) expect(DATA_INVENTORY[`custom.${table}`]).toBeDefined()
})

it("discovers every installed core module and fails for an unreviewed model or column", () => {
  const root = join(__dirname, "../../../../../../node_modules/@medusajs")
  let count = 0
  for (const module of readdirSync(root)) {
    const entry = join(root, module, "dist/models/index.js")
    if (!existsSync(entry)) continue
    const models = require(entry)
    for (const [name, model] of Object.entries(models) as Array<[string, any]>) {
      if (typeof model?.parse !== "function") continue
      count++
      const key = `${module}.${name}`
      expect(CORE_MODEL_COLUMNS[key]).toEqual(Object.keys(model.parse().schema).sort())
      expect(DATA_INVENTORY[key]).toBeDefined()
    }
  }
  expect(count).toBeGreaterThan(100)
})


it("discovers every installed link table and both custom relationship definitions", () => {
  const dir = join(__dirname, "../../../../../../node_modules/@medusajs/link-modules/dist/definitions")
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".js") && name !== "index.js")) {
    for (const link of Object.values(require(join(dir, file))) as any[]) {
      if (!link.databaseConfig?.tableName) continue
      const table = link.databaseConfig.tableName
      expect(CORE_LINK_COLUMNS[table]).toEqual([...link.primaryKeys].sort())
      expect(DATA_INVENTORY[`links.${table}`]).toBeDefined()
    }
  }
  const custom = join(__dirname, "../../../links")
  for (const file of readdirSync(custom).filter((name) => name.endsWith(".ts"))) expect(DATA_INVENTORY[`links.custom.${file.replace(/\.ts$/, "")}`]).toBeDefined()
})


it("discovers runtime SQL tables outside module models and requires their reviewed treatment", () => {
  const root = join(__dirname, "../../../")
  const files = listFiles(root, [".ts"]).filter((file) => !file.includes("/migrations/") && !file.includes("/__tests__/"))
  const discovered: string[] = []
  for (const file of files) {
    const source = readFileSync(file, "utf8")
    const ast = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true)
    const constants = new Map<string, string>()
    const declarations: string[] = []
    function visit(node: ts.Node) {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isStringLiteral(node.initializer)) constants.set(node.name.text, node.initializer.text)
      if (ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isStringLiteral(node)) {
        const text = node.getText(ast)
        for (const match of text.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?["`]?([a-z_]+|\$\{([a-z_]+)\})/gi)) {
          declarations.push(match[2] ? constants.get(match[2]) ?? `unreviewed:${match[2]}` : match[1])
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(ast)
    for (const table of declarations) {
      discovered.push(table)
      expect(DATA_INVENTORY[`custom.${table}`] ?? DATA_INVENTORY[`runtime.${table}`]).toBeDefined()
    }
  }
  expect([...new Set(discovered)].sort()).toEqual(["smart_search_budget", "smart_search_doc"])
})


function bundledSources(archive: string) {
  // Next already bundles node-tar. Read entries without extraction or platform tar globbing.
  const tar = require("next/dist/compiled/tar")
  const sources = new Map<string, string>()
  tar.t({
    file: archive,
    sync: true,
    onentry(entry: Readable & { path: string }) {
      if (!/\.[jt]s$/.test(entry.path) || entry.path.endsWith(".d.ts")) {
        entry.resume()
        return
      }
      const chunks: Buffer[] = []
      entry.on("data", (chunk: Buffer) => chunks.push(chunk))
      entry.on("end", () => sources.set(entry.path, Buffer.concat(chunks).toString("utf8")))
    },
  })
  return sources
}

function pluginModels() {
  const root = join(__dirname, "../../../../../..")
  const models = new Map<string, string[]>()
  // Every bundled archive is inspected, including dormant provider packages.
  for (const archive of readdirSync(join(root, "vendor")).filter((file) => file.endsWith(".tgz"))) {
    const sources = bundledSources(join(root, "vendor", archive))
    for (const [file, source] of sources) {
      if (file.endsWith(".js")) for (const match of source.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?["`]?([a-z_]+)/gi)) if (!models.has(match[1])) models.set(match[1], [])
    }
    for (const [file, source] of sources) {
      if (!/\/models\/.*\.[jt]s$/.test(file)) continue
      const definitions = modelDefinitions(source)
      if (!definitions.length) throw new Error("Unrecognised bundled plugin model")
      for (const parsed of definitions) models.set(parsed.table, parsed.columns)
    }
  }
  // Inspect installed non-core packages configured as plugins, not just bundled archives.
  const config = readFileSync(join(root, "apps/backend/medusa-config.ts"), "utf8")
  const dependencies = JSON.parse(readFileSync(join(root, "apps/backend/package.json"), "utf8")).dependencies
  for (const name of Object.keys(dependencies).filter((name) => !name.startsWith("@medusajs/") && config.includes(`"${name}"`))) {
    const dir = join(root, "node_modules", name)
    const files = listFiles(dir, [".js", ".ts"], { hidden: true, ignoreVendored: false })
    for (const file of files.filter((file) => !file.endsWith(".d.ts"))) {
      const source = readFileSync(file, "utf8")
      for (const match of source.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?["`]?([a-z_]+)/gi)) if (!models.has(match[1])) models.set(match[1], [])
      if (!file.includes("/models/")) continue
      for (const parsed of modelDefinitions(source)) models.set(parsed.table, parsed.columns)
    }
  }
  return models
}

function pluginCoverage(models: Map<string, string[]>, inventory = DATA_INVENTORY) {
  return [...models].filter(([table, columns]) => !inventory[`plugin.${table}`] || JSON.stringify(PLUGIN_MODEL_COLUMNS[table]) !== JSON.stringify(columns)).map(([table]) => table)
}

it("CCPA5: discovers bundled and configured plugin models and rejects an omitted personal module", () => {
  const models = pluginModels()
  expect(models.size).toBeGreaterThan(0)
  expect(pluginCoverage(models)).toEqual([])
  for (const table of models.keys()) {
    const incomplete = { ...DATA_INVENTORY }
    delete incomplete[`plugin.${table}`]
    expect(pluginCoverage(models, incomplete)).toContain(table)
  }
})

it("CCPA5: inspects bracketed archive paths with a bsdtar-style tar in PATH", () => {
  const archive = join(__dirname, "../../../../../../vendor/octopay-medusa-0.9.6.tgz")
  const bracketedPath = "package/.medusa/server/src/api/admin/octocart/payments/[id]/capture/route.js"
  expect(() => execFileSync("tar", ["-xOzf", archive, bracketedPath], { env: process.env, stdio: "pipe" })).toThrow("unescaped bracket pattern")
  const subprocess = jest.spyOn(require("node:child_process"), "execFileSync")
  try {
    expect(bundledSources(archive).get(bracketedPath)?.length).toBeGreaterThan(0)
    expect(pluginCoverage(pluginModels())).toEqual([])
    expect(subprocess.mock.calls.some(([command]) => command === "tar")).toBe(false)
  } finally {
    subprocess.mockRestore()
  }
})

it("CCPA6: rejects an added personal column on an already classified plugin table", () => {
  expect(schemaCoverage([{ table_name: "octocart_bridge_alias", column_name: "customer_email" }])).toContain("octocart_bridge_alias")
})

it.each(["order_id", "cart_id", "phone", "personal_payload"])("CCPA6: rejects an unlisted table with only %s", (column) => {
  expect(schemaCoverage([{ table_name: "unreviewed_subject_copy", column_name: column }])).toContain("unreviewed_subject_copy")
})

it("CCPA5: every recovery column has an inventoried ownership dependency", () => {
  const protectedFields = RECOVERY_EXPORT_LINKS.flatMap((link) => [link.field, ...link.dependent])
  const columns = MODEL_COVERAGE.abandoned_cart.columns.filter((column) => /^(restored|recovered)_/.test(column))
  for (const column of columns) expect(protectedFields).toContain(column)
  for (const link of RECOVERY_EXPORT_LINKS) expect(SOURCES.some((source) => source.section === link.parent)).toBe(true)
})


it("CCPA5: multiple personal models in a plugin file cannot hide an earlier table", () => {
  const definitions = modelDefinitions('model.define("plugin_person", { email: model.text() }); model.define("plugin_receipt", { customer_id: model.text() })')
  expect(definitions.map((model) => model.table)).toEqual(["plugin_person", "plugin_receipt"])
  expect(pluginCoverage(new Map(definitions.map((model) => [model.table, model.columns])))).toEqual(["plugin_person", "plugin_receipt"])
})

it("CCPA6: unit inventory coverage works without any lane database or Redis environment", () => {
  const previous = { DATABASE_URL: process.env.DATABASE_URL, REDIS_URL: process.env.REDIS_URL }
  delete process.env.DATABASE_URL
  delete process.env.REDIS_URL
  try {
    expect(reviewedSchemaRows().length).toBeGreaterThan(100)
    expect(schemaCoverage(reviewedSchemaRows())).toEqual([])
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

it("CCPA6: every reviewed table requires a complete explicit personal-data treatment", () => {
  for (const field of ["find", "disclose", "erase", "writers", "finance", "defer"] as const) {
    const incomplete = { ...DATA_INVENTORY, "custom.email_preference": { ...DATA_INVENTORY["custom.email_preference"], [field]: "" } }
    expect(schemaCoverage(reviewedSchemaRows(), incomplete)).toContain("email_preference")
  }
  const incomplete = { ...DATA_INVENTORY }
  delete incomplete["custom.email_preference"]
  expect(schemaCoverage(reviewedSchemaRows(), incomplete)).toContain("email_preference")
})

it("CCPA6: rejects removed columns and matching table names in an unreviewed schema", () => {
  const rows = reviewedSchemaRows()
  expect(schemaCoverage(rows.filter((row) => !(row.table_name === "email_preference" && row.column_name === "email")))).toContain("email_preference")
  expect(schemaCoverage([{ table_schema: "unreviewed", table_name: "customer", column_name: "email" }])).toContain("customer")
})

it("CCPA6: every classified schema table rejects column drift and omitted treatment", () => {
  for (const [key, table] of Object.entries(REVIEWED_SCHEMA)) {
    const [table_schema, table_name] = key.split(".")
    const rows = table.columns.map((column_name) => ({ table_schema, table_name, column_name }))
    expect(schemaCoverage(rows)).toEqual([])
    for (const column_name of ["customer_email", "order_id_copy", "cart_id_copy", "phone_copy", "personal_payload_copy"]) {
      expect(schemaCoverage([...rows, { table_schema, table_name, column_name }])).toContain(table_name)
    }
    const incomplete = { ...DATA_INVENTORY }
    delete incomplete[table.inventoryKey]
    expect(schemaCoverage(rows, incomplete)).toContain(table_name)
  }
})

it("CCPA6: model, plugin and fixture coverage never construct a live database pool", () => {
  expect(require("@medusajs/framework/pg").Pool).not.toHaveBeenCalled()
})

it("CCPA6: dormant bundled plugin schema columns include the reviewed model and framework timestamps", () => {
  for (const [table, columns] of Object.entries(PLUGIN_MODEL_COLUMNS)) {
    expect(REVIEWED_SCHEMA[`public.${table}`].inventoryKey).toBe(`plugin.${table}`)
    if (table in PLUGIN_090_MODEL_COLUMNS || table in PLUGIN_092_MODEL_COLUMNS || table in PLUGIN_094_MODEL_COLUMNS || table in PLUGIN_096_MODEL_COLUMNS) continue
    expect([...REVIEWED_SCHEMA[`public.${table}`].columns].sort()).toEqual([...columns, "created_at", "updated_at", "deleted_at"].sort())
  }
})

it("CCPA6: plugin 0.9.0 tables are classified from the migrated physical schema, which holds every parsed model column", () => {
  // Raw-SQL tables have no parsed columns and DML spreads parse as "unsupported", so the physical columns (read from a
  // database migrated 0.5.2 -> 0.9.0) are the reviewed truth; the exact column check is schemaCoverage above.
  for (const [table, columns] of Object.entries(PLUGIN_090_MODEL_COLUMNS)) {
    const physical = REVIEWED_SCHEMA[`public.${table}`]?.columns ?? []
    expect(physical.length).toBeGreaterThan(0)
    for (const column of columns.filter((name) => name !== "unsupported")) expect(physical).toContain(column)
  }
})

it("CCPA6: the plugin 0.9.2 catalog state ledger is classified from its migrated columns and holds no shopper column", () => {
  // Read from the lane database after Migration20261206000100 ran (lane plugin-092). A later release adding a customer,
  // order, cart, email or free-text column fails here and needs a new review.
  expect(Object.keys(PLUGIN_092_MODEL_COLUMNS)).toEqual(["octocart_catalog_state"])
  expect(Object.keys(PLUGIN_094_MODEL_COLUMNS)).toEqual(["octocart_mirror_approved"])
  const physical = REVIEWED_SCHEMA["public.octocart_catalog_state"].columns
  expect(physical).toContain("source_product_id")
  for (const column of physical) expect(column).not.toMatch(/customer|order|cart|email|phone|address|actor|payload|note|session/)
  expect(DATA_INVENTORY["plugin.octocart_catalog_state"]).toBeDefined()
})

it("CCPA6: the plugin 0.9.6 product change list is classified from its migrated columns and holds no shopper column", () => {
  // Read from a copy of the store database after Migration20261209000100 ran (lane plugin-096).
  expect(Object.keys(PLUGIN_096_MODEL_COLUMNS)).toEqual(["octocart_catalog_outbox"])
  const physical = REVIEWED_SCHEMA["public.octocart_catalog_outbox"].columns
  expect(physical).toContain("product_id")
  for (const column of physical) expect(column).not.toMatch(/customer|order|cart|email|phone|address|actor|payload|note|session/)
  expect(DATA_INVENTORY["plugin.octocart_catalog_outbox"]).toBeDefined()
})

it("CCPA6: physical schema classifications agree with custom and installed model registries", () => {
  for (const table of Object.keys(MODEL_COVERAGE)) {
    expect(REVIEWED_SCHEMA[`public.${table}`]?.inventoryKey).toBe(`custom.${table}`)
  }
  const keys = new Map<string, string[]>()
  for (const key of Object.keys(CORE_MODEL_COLUMNS)) {
    const [module, name] = key.split(".")
    const model = require(join(__dirname, "../../../../../../node_modules/@medusajs", module, "dist/models/index.js"))[name]
    const table = model.parse().tableName.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase()
    keys.set(table, [...(keys.get(table) ?? []), key])
  }
  // Optional/virtual installed models need inventory review even when they have no physical lane table.
  // The earlier installed-model test requires their treatment independently of this schema fixture.
  for (const [table, alternatives] of keys) {
    const reviewed = REVIEWED_SCHEMA[`public.${table}`]
    if (reviewed) expect(alternatives).toContain(reviewed.inventoryKey)
  }
  for (const [physical, reviewed] of Object.entries(REVIEWED_SCHEMA)) {
    if (CORE_MODEL_COLUMNS[reviewed.inventoryKey]) expect(keys.get(physical.split(".")[1])).toContain(reviewed.inventoryKey)
  }
  const dir = join(__dirname, "../../../../../../node_modules/@medusajs/link-modules/dist/definitions")
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".js") && name !== "index.js")) {
    for (const link of Object.values(require(join(dir, file))) as any[]) {
      const table = link.databaseConfig?.tableName
      if (table && REVIEWED_SCHEMA[`public.${table}`]) expect(REVIEWED_SCHEMA[`public.${table}`].inventoryKey).toBe(`links.${table}`)
    }
  }
})

it("CCPA6: descriptive text cannot replace an explicit personal-data disposition", () => {
  const incomplete = { ...DATA_INVENTORY, "custom.email_preference": { ...DATA_INVENTORY["custom.email_preference"], erase: "Pending a future treatment review without a chosen disposition" } }
  expect(schemaCoverage(reviewedSchemaRows(), incomplete)).toContain("email_preference")
})
