import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { request as httpRequest, createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { sign } from "jsonwebtoken"
import { configManager } from "@medusajs/framework/config"
import { ApiLoader } from "@medusajs/framework/http"

// Access audit 8, round 2 (review REJECT on round 1). Router-level proof: the REAL Medusa ApiLoader loads the WHOLE
// installed core admin API (routes, core middlewares, query configs and validators) plus this repository's staff gate
// and view-configuration overrides, and HTTP requests go through Express. Only the data layer (query, remoteQuery,
// settings) is a fake, and it returns the planted personal values whatever fields are asked for, so the guarantee
// shown here is the response boundary, not the projection.
//  - Finding 1: pricing rules naming a customer never reach a caller without customers.view, through any catalogue
//    family that can reach a price (default projections and an explicit fields= request per family).
//  - Finding 2: another person's saved view is the same 404 as a missing one, for every role and method,
//    whatever ?fields= asks for, with the feature on; with it off the core 404 is unchanged.

const roles: Record<string, string | null> = {
  user_owner: "owner",
  user_manager: "manager",
  user_support: "support",
  user_catalog: "catalog",
  user_desk: "desk",
  user_roleless: null,
}

jest.mock("../role-lookup", () => ({
  forgetRole: () => undefined,
  roleOf: async (_scope: unknown, userId: string) => (userId in roles ? roles[userId] : null),
}))
jest.mock("../audit", () => ({
  ...jest.requireActual("../audit"),
  recordAudit: jest.fn(async () => "stfaud_test"),
  staffIpDigest: () => null,
}))
// Access audit 9, finding 1: the two view-configuration workflows are recorded instead of run (the data layer is a
// fake), so a test can tell "reached core and changed the view" from "refused before core".
const viewWrites: Array<{ kind: string; input: Record<string, unknown> }> = []
jest.mock("@medusajs/core-flows", () => {
  const actual = jest.requireActual("@medusajs/core-flows")
  const recorder = (kind: string) => () => ({
    run: async ({ input }: { input: Record<string, unknown> }) => {
      viewWrites.push({ kind, input })
      return { result: { id: (input.id as string | undefined) ?? "vc_new" } }
    },
  })
  return new Proxy(actual, {
    get: (target, key) => key === "createViewConfigurationWorkflow" ? recorder("create")
      : key === "updateViewConfigurationWorkflow" ? recorder("update")
        : key === "setLayoutConfigurationWorkflow" ? recorder("layout_set")
          : key === "clearLayoutConfigurationWorkflow" ? recorder("layout_clear")
            : target[key as keyof typeof target],
  })
})
jest.mock("../../../modules/staff/authorization", () => ({
  ...jest.requireActual("../../../modules/staff/authorization"),
  guardStaffTransactions: () => undefined,
  withStaffAuthorization: (_caller: unknown, action: () => unknown) => action(),
  // Review of audit 9, finding 4: shared-default writes carry admin.write into the write transaction. Recorded with the
  // order of the workflow calls, so a test can tell the write ran INSIDE that context.
  withExtraStaffPermission: async (permission: string, action: () => unknown) => {
    extraPermissions.push(permission)
    viewWrites.push({ kind: "extra_permission_open", input: { permission } })
    try { return await action() } finally { viewWrites.push({ kind: "extra_permission_close", input: { permission } }) }
  },
}))
const extraPermissions: string[] = []

const SRC = join(__dirname, "..", "..", "..")
const CORE_API = join(dirname(require.resolve("@medusajs/medusa/package.json")), "dist", "api")
const JWT_SECRET = "router-test-secret"
const express = require("express")

jest.setTimeout(300_000)

// Planted personal values: none of these may reach a caller without customers.view.
const PERSONAL = /cus_private|buyer@example\.com|cusgroup_1|ordli_secret|reservation note/
// The catalog role holds inventory.history: it keeps reservation rows whole, as before this change (stock work).
const PERSONAL_FOR_CATALOG = /cus_private|buyer@example\.com|cusgroup_1/
const rules = () => [
  { id: "prule_1", attribute: "customer_id", value: "cus_private", operator: "eq" },
  { id: "prule_2", attribute: "customer.email", value: "buyer@example.com", operator: "eq" },
  { id: "prule_3", attribute: "customer.groups.id", value: "cusgroup_1", operator: "eq" },
  { id: "prule_4", attribute: "region_id", value: "reg_public", operator: "eq" },
]
const price = () => ({
  id: "price_1", amount: 10, currency_code: "usd", rules_count: 4, price_rules: rules(),
  // The fake ignores projections, so it can return a price list row; its rules are still filtered. Whether a price list
  // (and its title) can be PROJECTED at all is the 403 test below.
  price_list: { id: "plist_1", price_list_rules: rules() },
})
// The ordinary price beside the customer-specific one: a restricted caller gets this one, never the other (round 3).
const publicPrice = () => ({ id: "price_public", amount: 30, currency_code: "usd", rules_count: 1, price_rules: [{ id: "prule_9", attribute: "region_id", value: "reg_public", operator: "eq" }] })
const variant = () => ({ id: "variant_1", title: "1/8", product_id: "prod_1", price_set: { id: "pset_1", prices: [publicPrice(), price()] }, prices: [publicPrice(), price()] })
const product = () => ({ id: "prod_1", title: "Product", variants: [variant()] })
const reservation = () => ({ id: "resitem_1", quantity: 1, line_item_id: "ordli_secret", external_id: "ordli_secret", metadata: { note: "reservation note" }, created_by: "user_staff", description: "reservation note" })
const inventoryItem = () => ({ id: "iitem_1", sku: "sku", variants: [variant()], reservation_items: [reservation()] })

const views: Record<string, Record<string, unknown>> = {
  vc_foreign: { id: "vc_foreign", entity: "orders", name: "Theirs", user_id: "user_other", is_system_default: false, configuration: { search: "buyer@example.com", filters: { email: "buyer@example.com" } } },
  vc_system: { id: "vc_system", entity: "orders", name: "Default", user_id: null, is_system_default: true, configuration: { visible_columns: ["id"] } },
  // Review of audit 9, finding 2: core keeps user_id when a view is promoted, so a system default can carry the user_id of
  // whoever promoted it. This one was promoted by an account that is now desk (demoted after the promotion).
  vc_promoted_desk: { id: "vc_promoted_desk", entity: "orders", name: "Promoted", user_id: "user_desk", is_system_default: true, configuration: { visible_columns: ["id"] } },
  vc_promoted_manager: { id: "vc_promoted_manager", entity: "orders", name: "Promoted", user_id: "user_manager", is_system_default: true, configuration: { visible_columns: ["id"] } },
}
const ownView = (actor: string) => ({ id: `vc_own_${actor}`, entity: "orders", name: "Mine", user_id: actor, is_system_default: false, configuration: { visible_columns: ["id"] } })

const rowsFor = (entity: string): unknown[] => {
  switch (entity) {
    case "product": return [product()]
    case "product_variant": case "variant": case "variants": return [variant()]
    case "product_collection": return [{ id: "pcol_1", title: "Col", products: [product()] }]
    case "product_category": return [{ id: "pcat_1", name: "Cat", products: [product()] }]
    case "product_option": return [{ id: "opt_1", title: "Size", products: [product()] }]
    case "sales_channel": case "sales_channels": return [{ id: "sc_1", name: "Default", products: [product()] }]
    case "stock_location": case "stock_locations": return [{ id: "sloc_1", name: "Warehouse", sales_channels: [{ id: "sc_1", products: [product()] }] }]
    case "inventory_items": case "inventory_item": case "inventory": return [inventoryItem()]
    case "inventory_levels": case "inventory_level": return [{ id: "ilev_1", inventory_item_id: "iitem_1", inventory_item: inventoryItem() }]
    // A price preference holds a free attribute/value pair: staff can key it on any context value, a customer included.
    case "price_preference": case "price_preferences": return [{ id: "ppref_1", attribute: "customer_id", value: "cus_private", is_tax_inclusive: true }]
    default: return []
  }
}
// Remote-query results serve both shapes the core handlers read: `rows[0]` and `{ rows, metadata }`.
const listResult = (rows: unknown[]) => Object.assign([...rows], { rows, metadata: { count: rows.length, skip: 0, take: 20 } })

let flagOn = true
const deleted: string[] = []
const activeSet: Array<{ actor: string; id: string }> = []
const graphCalls: Array<{ entity: string; fields: string[]; filters: Record<string, unknown> }> = []
const query = {
  graph: async (input: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => {
    graphCalls.push({ entity: input.entity, fields: input.fields, filters: input.filters ?? {} })
    if (input.entity === "view_configuration") {
      const id = input.filters?.id as string | undefined
      const all = { ...views, ...Object.fromEntries(Object.keys(roles).map((a) => [`vc_own_${a}`, ownView(a)])) }
      const row = id ? all[id] : undefined
      // Honour the requested top-level fields, as the database does: this is what made the core check skippable.
      const picked = row ? Object.fromEntries(Object.entries(row).filter(([k]) => input.fields.includes(k) || input.fields.includes("*"))) : undefined
      return { data: picked ? [picked] : [], metadata: { count: picked ? 1 : 0, skip: 0, take: 20 } }
    }
    const rows = rowsFor(input.entity)
    return { data: rows, metadata: { count: rows.length, skip: 0, take: 20 } }
  },
}
const remoteQuery = async (queryObject: Record<string, unknown>) => {
  const root = (queryObject.__value ?? queryObject) as Record<string, unknown>
  const entryPoint = Object.keys(root)[0]
  return listResult(rowsFor(entryPoint))
}
const settings = {
  getActiveViewConfiguration: async (_entity: string, actor: string) => ownView(actor),
  setActiveViewConfiguration: async (_entity: string, actor: string, id: string) => { activeSet.push({ actor, id }) },
  clearActiveViewConfiguration: async () => undefined,
  deleteViewConfigurations: async (id: string) => { deleted.push(id) },
  listLayoutConfigurations: async () => [],
  getSystemDefaultLayoutConfiguration: async () => null,
  getActiveLayoutScope: async () => null,
}

let server: Server
let fixture: string
let socketPath: string

beforeAll(async () => {
  fixture = mkdtempSync(join(tmpdir(), "rf-catalog-router-"))
  socketPath = join(fixture, "s.sock")
  const appApi = join(fixture, "api")
  // The real application overrides at their real paths.
  for (const route of ["admin/views/[entity]/configurations", "admin/views/[entity]/configurations/[id]", "admin/views/[entity]/configurations/active",
    "admin/layouts/[zone]/configuration",
    // Round 1 closed families served by this repository.
    "admin/staff/orders/stages", "admin/staff/order-stages", "admin/listing-assistant/generations"]) {
    mkdirSync(join(appApi, route), { recursive: true })
    writeFileSync(join(appApi, route, "route.js"), `module.exports = require(${JSON.stringify(join(SRC, "api", route, "route.ts"))})\n`)
  }
  writeFileSync(join(appApi, "middlewares.js"),
    `const { staffRoutes } = require(${JSON.stringify(join(SRC, "lib", "staff", "routes.ts"))})\n` +
    `module.exports = { default: { routes: staffRoutes } }\n`)
  configManager.loadConfig({
    projectConfig: { http: { jwtSecret: JWT_SECRET, cookieSecret: "x", adminCors: "", storeCors: "", authCors: "" } } as never,
    baseDir: fixture,
    throwOnValidationError: false,
  })
  const logger = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined, log: () => undefined }
  const services: Record<string, unknown> = {
    logger,
    configModule: { ...configManager.config, projectConfig: { ...configManager.config.projectConfig, http: { ...configManager.config.projectConfig.http, jwtSecret: JWT_SECRET } } },
    query,
    remoteQuery,
    settings,
    featureFlagRouter: { isFeatureEnabled: (key: string) => (key === "view_configurations" ? flagOn : false) },
    staff: { listStaffApiKeyRoles: async () => [] },
    api_key: { authenticate: async () => false },
  }
  const container = { resolve: (key: string) => {
    if (key in services) return services[key]
    throw new Error(`Unexpected dependency ${key}`)
  } }
  const app = express()
  app.use((req: { scope?: unknown }, _res: unknown, next: () => void) => { req.scope = container; next() })
  // Core first, then the application, exactly as Medusa's api loader orders sources.
  await new ApiLoader({ app, sourceDir: [CORE_API, appApi], container: container as never }).load()
  server = createServer(app)
  await new Promise<void>((resolve) => server.listen(socketPath, resolve))
})

afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  if (fixture) rmSync(fixture, { recursive: true, force: true })
})

function call(method: string, path: string, actor: string, body?: unknown): Promise<{ status: number; text: string; body: Record<string, any> }> {
  const authorization = `Bearer ${sign({ actor_id: actor, actor_type: "user", auth_identity_id: `authid_${actor}`, app_metadata: { admin: true }, user_metadata: {} }, JWT_SECRET)}`
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath, method, path, headers: {
      authorization,
      ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}),
    } }, (res) => {
      let text = ""
      res.on("data", (c) => (text += c))
      res.on("end", () => {
        let parsed: Record<string, any> = {}
        try { parsed = JSON.parse(text) } catch { parsed = { raw: text } }
        resolve({ status: res.statusCode ?? 0, text, body: parsed })
      })
    })
    req.on("error", reject)
    if (payload) req.write(payload)
    req.end()
  })
}

// Every catalogue family a role-less account reaches whose projection can reach a price: default projection and an
// explicit fields= request naming the raw rule rows. Spellings vary (case, escapes, trailing slash).
const PRICE_READS: Array<[string, string]> = [
  ["products default list", "/admin/products"],
  ["products default detail", "/admin/products/prod_1"],
  ["products explicit", "/admin/products?fields=id,variants.prices.price_rules.attribute,variants.prices.price_rules.value"],
  ["products spelling", "/admin/PRODUCTS/?fields=%2Bvariants.prices.price_rules.value"],
  ["product variants default list", "/admin/product-variants"],
  ["product variants explicit", "/admin/product-variants?fields=id,prices.price_rules.value,prices.price_rules.attribute"],
  ["product variants nested", "/admin/products/prod_1/variants?fields=id,prices.price_rules.value,prices.price_rules.attribute"],
  ["collections nested", "/admin/collections?fields=id,products.variants.price_set.prices.price_rules.attribute,products.variants.price_set.prices.price_rules.value"],
  ["collection detail nested", "/admin/collections/pcol_1?fields=id,products.variants.price_set.prices.price_rules.value"],
  ["categories nested", "/admin/product-categories?fields=id,products.variants.price_set.prices.price_rules.value"],
  ["product options nested", "/admin/product-options?fields=id,products.variants.price_set.prices.price_rules.value"],
  ["sales channels nested", "/admin/sales-channels?fields=id,products.variants.price_set.prices.price_rules.value"],
  ["stock locations nested", "/admin/stock-locations?fields=id,sales_channels.products.variants.price_set.prices.price_rules.value"],
  ["inventory items nested", "/admin/inventory-items?fields=id,variants.price_set.prices.price_rules.value,*reservation_items"],
  ["location levels nested", "/admin/inventory-items/iitem_1/location-levels?fields=id,inventory_item.variants.price_set.prices.price_rules.value"],
]

describe("catalogue reads on the real Medusa router: pricing rules (finding 1)", () => {
  it.each(PRICE_READS)("%s: role-less and catalog callers get no customer rule or customer-conditioned price; region prices survive", async (_name, path) => {
    for (const actor of ["user_roleless", "user_catalog"]) {
      const r = await call("GET", path, actor)
      expect({ actor, status: r.status }).toEqual({ actor, status: 200 })
      const personal = actor === "user_catalog" ? PERSONAL_FOR_CATALOG : PERSONAL
      expect({ actor, leaked: r.text.match(personal)?.[0] ?? null }).toEqual({ actor, leaked: null })
      // The planted prices did reach the response: this is a real proof, not an empty list.
      expect({ actor, path, reached: r.text.includes("reg_public") }).toEqual({ actor, path, reached: true })
      // The customer-specific price is omitted whole, not emptied into an ordinary price (round 2 finding 2).
      expect({ actor, path, personalPrice: r.text.includes('"price_1"') }).toEqual({ actor, path, personalPrice: false })
    }
  })

  it("the default product read still returns the public region rule in both shapes", async () => {
    const r = await call("GET", "/admin/products", "user_roleless")
    expect(r.body.products[0].variants[0].prices.map((p: { id: string; rules: unknown }) => [p.id, p.rules])).toEqual([["price_public", { region_id: "reg_public" }]])
    const v = await call("GET", "/admin/product-variants?fields=id,prices.price_rules.attribute,prices.price_rules.value", "user_roleless")
    expect(v.text).toContain("reg_public")
  })

  it.each(["user_owner", "user_manager", "user_support"])("%s (customers.view) keeps every rule", async (actor) => {
    const r = await call("GET", "/admin/products", actor)
    expect(r.status).toBe(200)
    const prices = r.body.products[0].variants[0].prices
    expect(prices.map((p: { id: string }) => p.id)).toEqual(["price_public", "price_1"])
    expect(prices[1].rules).toMatchObject({ customer_id: "cus_private", region_id: "reg_public" })
  })

  it("a restricted caller can no longer project a price's price list (title, rules)", async () => {
    for (const actor of ["user_roleless", "user_catalog"]) {
      for (const path of ["/admin/products?fields=variants.prices.price_list.title", "/admin/product-variants?fields=*prices.price_list"]) {
        const r = await call("GET", path, actor)
        expect({ actor, path, status: r.status }).toEqual({ actor, path, status: 403 })
      }
    }
  })

  it("reservation rows: role-less loses the order line link, catalog (inventory.history) keeps it", async () => {
    const roleless = await call("GET", "/admin/inventory-items?fields=id,*reservation_items", "user_roleless")
    expect(roleless.body.inventory_items[0].reservation_items[0]).toEqual({ id: "resitem_1", quantity: 1 })
    const catalog = await call("GET", "/admin/inventory-items?fields=id,*reservation_items", "user_catalog")
    expect(catalog.body.inventory_items[0].reservation_items[0].line_item_id).toBe("ordli_secret")
  })

  it("desk (customers.view) keeps every rule, as before", async () => {
    const r = await call("GET", "/admin/products", "user_desk")
    expect(r.status).toBe(200)
    expect(r.text).toContain("cus_private")
  })
})

describe("saved views on the real Medusa router (finding 2)", () => {
  const VIEW = "/admin/views/orders/configurations"
  beforeEach(() => { flagOn = true; deleted.length = 0; activeSet.length = 0 })

  const ACCESS = ["user_owner", "user_manager", "user_support", "user_catalog", "user_roleless"]

  it.each(ACCESS)("%s: a foreign view is the same 404 as a missing one, whatever fields are asked", async (actor) => {
    for (const fields of ["", "?fields=id,configuration", "?fields=configuration", "?fields=id,user_id,configuration"]) {
      const foreign = await call("GET", `${VIEW}/vc_foreign${fields}`, actor)
      const missing = await call("GET", `${VIEW}/vc_missing${fields}`, actor)
      expect({ fields, status: foreign.status }).toEqual({ fields, status: 404 })
      expect(foreign.text).not.toMatch(PERSONAL)
      expect(foreign.body.type).toBe(missing.body.type)
      expect(foreign.body.message.replace("vc_foreign", "X")).toBe(missing.body.message.replace("vc_missing", "X"))
    }
    // Another spelling of the same path reaches the same override.
    expect((await call("GET", `/admin/VIEWS/orders/configurations/vc_foreign/?fields=configuration`, actor)).status).toBe(404)
  })

  it.each(ACCESS)("%s: own views and system defaults still read; another entity's path hides the view", async (actor) => {
    const own = await call("GET", `${VIEW}/vc_own_${actor}?fields=id,configuration`, actor)
    expect(own.status).toBe(200)
    expect(own.body.view_configuration.id).toBe(`vc_own_${actor}`)
    expect((await call("GET", `${VIEW}/vc_system`, actor)).status).toBe(200)
    expect((await call("GET", `/admin/views/products/configurations/vc_own_${actor}`, actor)).status).toBe(404)
  })

  it("owner and manager: update, delete and set-active on a foreign view are the missing-view 404 and change nothing", async () => {
    for (const actor of ["user_owner", "user_manager", "user_roleless"]) {
      const update = await call("POST", `${VIEW}/vc_foreign?fields=id`, actor, { name: "x" })
      const del = await call("DELETE", `${VIEW}/vc_foreign`, actor)
      const active = await call("POST", `${VIEW}/active`, actor, { view_configuration_id: "vc_foreign" })
      const activeMissing = await call("POST", `${VIEW}/active`, actor, { view_configuration_id: "vc_missing" })
      for (const r of [update, del, active]) expect({ actor, status: r.status }).toEqual({ actor, status: 404 })
      expect(active.body.type).toBe(activeMissing.body.type)
      expect(active.body.message.replace("vc_foreign", "X")).toBe(activeMissing.body.message.replace("vc_missing", "X"))
    }
    expect(deleted).toEqual([])
    expect(activeSet).toEqual([])
  })

  it("own view: delete and set-active still work", async () => {
    expect((await call("DELETE", `${VIEW}/vc_own_user_manager`, "user_manager")).status).toBe(200)
    expect(deleted).toEqual(["vc_own_user_manager"])
    expect((await call("POST", `${VIEW}/active`, "user_manager", { view_configuration_id: "vc_own_user_manager" })).status).toBe(200)
    expect((await call("POST", `${VIEW}/active`, "user_manager", { view_configuration_id: null })).status).toBe(200)
    expect(activeSet).toEqual([{ actor: "user_manager", id: "vc_own_user_manager" }])
  })

  it("the list and the active read stay scoped to the caller by core", async () => {
    graphCalls.length = 0
    const list = await call("GET", `${VIEW}?user_id=user_other`, "user_roleless")
    expect(list.status).toBe(200)
    const call0 = graphCalls.find((c) => c.entity === "view_configuration")!
    expect(call0.filters.$or).toEqual([{ user_id: "user_roleless" }, { is_system_default: true }])
    const active = await call("GET", `${VIEW}/active`, "user_roleless")
    expect(active.body.view_configuration.user_id).toBe("user_roleless")
  })

  it("feature off: every views configuration route is the core 404, foreign or not", async () => {
    flagOn = false
    for (const [method, path, body] of [
      ["GET", `${VIEW}/vc_foreign?fields=id,configuration`, undefined],
      ["GET", `${VIEW}/vc_missing`, undefined],
      ["POST", `${VIEW}/vc_foreign`, { name: "x" }],
      ["DELETE", `${VIEW}/vc_foreign`, undefined],
      ["POST", `${VIEW}/active`, { view_configuration_id: "vc_foreign" }],
      ["GET", VIEW, undefined],
    ] as const) {
      const r = await call(method, path, "user_owner", body)
      expect({ method, path, status: r.status, message: r.body.message }).toEqual({ method, path, status: 404, message: "Route not found" })
    }
    expect(deleted).toEqual([])
  })
})

// Access audit 9, finding 1: system default layouts (no user_id) are shared by every staff member. Creating one,
// promoting a view to one, editing or deleting one needs admin.write (owner, manager, legacy accounts and unassigned
// secret keys, exactly the callers who could already change any shared setting). Roles that hold only admin.ui
// (role-less, desk, catalog, marketing, growth) keep their own views and are refused with a 403 before core runs.
describe("shared default layouts on the real Medusa router (audit 9, finding 1)", () => {
  const VIEW = "/admin/views/orders/configurations"
  const configuration = { visible_columns: ["id"], column_order: ["id"], filters: { status: ["paid"] } }
  beforeEach(() => { flagOn = true; deleted.length = 0; viewWrites.length = 0; extraPermissions.length = 0 })

  const RESTRICTED = ["user_roleless", "user_catalog", "user_desk", "user_support"]
  const SHARED_EDITORS = ["user_owner", "user_manager"]

  it.each(RESTRICTED)("%s: cannot create, promote, edit or delete a system default", async (actor) => {
    const attempts = [
      await call("POST", VIEW, actor, { is_system_default: true, configuration }),
      await call("POST", `${VIEW}/vc_own_${actor}`, actor, { is_system_default: true }),
      await call("POST", `${VIEW}/vc_system`, actor, { configuration: { filters: { status: ["paid"] } } }),
      await call("POST", `${VIEW}/vc_system`, actor, { name: "x" }),
      await call("DELETE", `${VIEW}/vc_system`, actor),
    ]
    for (const r of attempts) {
      expect({ actor, status: r.status }).toEqual({ actor, status: 403 })
      expect(r.body.message).toMatch(/owner or manager/)
    }
    expect(viewWrites).toEqual([])
    expect(deleted).toEqual([])
  })

  it.each(RESTRICTED)("%s: own views still create, edit and delete", async (actor) => {
    const created = await call("POST", VIEW, actor, { name: "Mine", configuration })
    expect(created.status).toBe(200)
    expect(viewWrites[0]).toMatchObject({ kind: "create", input: { user_id: actor } })
    expect((await call("POST", `${VIEW}/vc_own_${actor}`, actor, { name: "Renamed" })).status).toBe(200)
    expect((await call("POST", `${VIEW}/vc_own_${actor}`, actor, { name: "Renamed", is_system_default: false })).status).toBe(200)
    expect(viewWrites.map((w) => w.kind)).toEqual(["create", "update", "update"])
    expect((await call("DELETE", `${VIEW}/vc_own_${actor}`, actor)).status).toBe(200)
    expect(deleted).toEqual([`vc_own_${actor}`])
    // Choosing a system default as one's own active layout is a personal setting and stays open.
    expect((await call("POST", `${VIEW}/active`, actor, { view_configuration_id: "vc_system" })).status).toBe(200)
  })

  it.each(SHARED_EDITORS)("%s: still creates, promotes, edits and deletes system defaults", async (actor) => {
    expect((await call("POST", VIEW, actor, { is_system_default: true, configuration })).status).toBe(200)
    const writes = () => viewWrites.filter((w) => !w.kind.startsWith("extra_permission"))
    expect(writes()[0]).toMatchObject({ kind: "create", input: { user_id: null, is_system_default: true } })
    expect((await call("POST", `${VIEW}/vc_own_${actor}`, actor, { is_system_default: true })).status).toBe(200)
    expect((await call("POST", `${VIEW}/vc_system`, actor, { name: "Default" })).status).toBe(200)
    expect(writes().map((w) => w.kind)).toEqual(["create", "update", "update"])
    expect((await call("DELETE", `${VIEW}/vc_system`, actor)).status).toBe(200)
    expect(deleted).toEqual(["vc_system"])
  })

  // Review of audit 9, finding 2: a promoted default that still carries its former owner's user_id is shared.
  it("a demoted former owner cannot edit or delete the default they promoted", async () => {
    const attempts = [
      await call("POST", `${VIEW}/vc_promoted_desk`, "user_desk", { name: "Mine again" }),
      await call("POST", `${VIEW}/vc_promoted_desk`, "user_desk", { configuration: { filters: { status: ["paid"] } } }),
      await call("DELETE", `${VIEW}/vc_promoted_desk`, "user_desk"),
    ]
    for (const r of attempts) {
      expect(r.status).toBe(403)
      expect(r.body.message).toMatch(/owner or manager/)
    }
    expect(viewWrites).toEqual([])
    expect(deleted).toEqual([])
  })

  it("a manager who promoted a view still edits and deletes it, inside the admin.write context", async () => {
    expect((await call("POST", `${VIEW}/vc_promoted_manager`, "user_manager", { name: "Default" })).status).toBe(200)
    expect(viewWrites.map((w) => w.kind)).toEqual(["extra_permission_open", "update", "extra_permission_close"])
    expect((await call("DELETE", `${VIEW}/vc_promoted_manager`, "user_manager")).status).toBe(200)
    expect(deleted).toEqual(["vc_promoted_manager"])
    expect(extraPermissions).toEqual(["admin.write", "admin.write"])
  })

  // Review of audit 9, finding 4: the write runs inside the admin.write transaction context, personal writes do not.
  it("shared-default writes run inside the admin.write transaction context; personal writes do not", async () => {
    await call("POST", VIEW, "user_manager", { is_system_default: true, configuration })
    expect(viewWrites.map((w) => w.kind)).toEqual(["extra_permission_open", "create", "extra_permission_close"])
    expect(extraPermissions).toEqual(["admin.write"])
    viewWrites.length = 0; extraPermissions.length = 0
    await call("POST", VIEW, "user_desk", { name: "Mine", configuration })
    expect(viewWrites.map((w) => w.kind)).toEqual(["create"])
    expect(extraPermissions).toEqual([])
  })

  // Review of audit 9, finding 3: a role-less user follows the gate's STAFF_UNASSIGNED_ACCESS mode.
  it("role-less user: refused in read_only mode, allowed in the explicit full opt-out (as the gate)", async () => {
    const before = process.env.STAFF_UNASSIGNED_ACCESS
    try {
      delete process.env.STAFF_UNASSIGNED_ACCESS
      expect((await call("POST", VIEW, "user_roleless", { is_system_default: true, configuration })).status).toBe(403)
      process.env.STAFF_UNASSIGNED_ACCESS = "full"
      expect((await call("POST", VIEW, "user_roleless", { is_system_default: true, configuration })).status).toBe(200)
      expect(viewWrites.filter((w) => w.kind === "create")).toHaveLength(1)
    } finally {
      if (before === undefined) delete process.env.STAFF_UNASSIGNED_ACCESS
      else process.env.STAFF_UNASSIGNED_ACCESS = before
    }
  })

  it("feature off: the create route is still the core 404", async () => {
    flagOn = false
    const r = await call("POST", VIEW, "user_owner", { is_system_default: true, configuration })
    expect({ status: r.status, message: r.body.message }).toEqual({ status: 404, message: "Route not found" })
    expect(viewWrites).toEqual([])
  })
})

// Review of audit 9, finding 1 (HIGH): the widget layout customizer is served with NO feature flag, and core
// `POST /admin/layouts/:zone/configuration` with `is_default: true` replaces the system default widget layout of a zone
// for every staff member (it could hide the Cash App, crypto or delivery widgets, or the landing guard). That write
// needs admin.write; a personal layout and clearing one's own layout stay on admin.ui.
describe("shared default widget layouts on the real Medusa router (review of audit 9, finding 1)", () => {
  const LAYOUT = "/admin/layouts/order.details/configuration"
  const configuration = { widgets: { "order-cashapp-payment": { hidden: true } } }
  beforeEach(() => { flagOn = false; viewWrites.length = 0; extraPermissions.length = 0 })
  afterAll(() => { flagOn = true })

  it.each(["user_roleless", "user_catalog", "user_desk", "user_support"])("%s: cannot set the default layout; own layout unchanged", async (actor) => {
    const refused = await call("POST", LAYOUT, actor, { is_default: true, configuration })
    expect(refused.status).toBe(403)
    expect(refused.body.message).toMatch(/owner or manager/)
    expect(viewWrites).toEqual([])
    const own = await call("POST", LAYOUT, actor, { is_default: false, configuration })
    expect(own.status).toBe(200)
    expect((await call("POST", LAYOUT, actor, { configuration })).status).toBe(200)
    expect(viewWrites.map((w) => [w.kind, w.input.is_default ?? null, w.input.user_id])).toEqual([
      ["layout_set", false, actor], ["layout_set", null, actor],
    ])
    expect((await call("DELETE", LAYOUT, actor)).status).toBe(200)
    expect((await call("GET", LAYOUT, actor)).status).toBe(200)
    expect(extraPermissions).toEqual([])
  })

  it.each(["user_owner", "user_manager"])("%s: still sets the default layout, inside the admin.write context", async (actor) => {
    const r = await call("POST", LAYOUT, actor, { is_default: true, configuration })
    expect(r.status).toBe(200)
    expect(viewWrites.map((w) => w.kind)).toEqual(["extra_permission_open", "layout_set", "extra_permission_close"])
    expect(viewWrites[1].input).toMatchObject({ is_default: true, user_id: actor })
    expect(extraPermissions).toEqual(["admin.write"])
  })

  it("a non-boolean is_default is refused by core validation before any write", async () => {
    const r = await call("POST", LAYOUT, "user_desk", { is_default: "true", configuration })
    expect(r.status).toBe(400)
    expect(viewWrites).toEqual([])
  })
})

// Round 1 closed these families at the gate; the review asked for proof on the real router, so routing spellings are
// shown rather than assumed. Express routes case-insensitively and ignores a trailing slash.
const ROUND1_CLOSED: string[] = [
  "/admin/search?q=a", "/admin/SEARCH/?q=a",
  "/admin/staff/orders/stages", "/admin/Staff/Orders/Stages/",
  "/admin/staff/order-stages", "/admin/staff/ORDER-STAGES/?late_hours=1",
  "/admin/shipping-options", "/admin/shipping-options/so_1?fields=*fulfillments", "/admin/Shipping-Options/",
  "/admin/shipping-option-types", "/admin/shipping-option-types/sotype_1",
  "/admin/fulfillment-sets/fuset_1/service-zones/serzo_1", "/admin/FULFILLMENT-SETS/fuset_1/service-zones/serzo_1/",
  "/admin/fulfillment-providers", "/admin/fulfillment-providers/fp_1/options",
  "/admin/refund-reasons", "/admin/refund-reasons/refr_1", "/admin/Refund-Reasons/",
  "/admin/translations?reference=order", "/admin/translations/entities?type=order", "/admin/Translations/Entities/?type=order",
  "/admin/listing-assistant/generations", "/admin/Listing-Assistant/Generations/",
]

describe("round 1 closed families on the real Medusa router", () => {
  it.each(ROUND1_CLOSED)("GET %s: a role-less account is refused by the staff gate", async (path) => {
    for (const method of ["GET", "HEAD"]) {
      const r = await call(method, path, "user_roleless")
      expect({ method, path, status: r.status }).toEqual({ method, path, status: 403 })
    }
    const r = await call("GET", path, "user_roleless")
    expect(r.body.message).toMatch(/^Not allowed /)
  })

  it.each(ROUND1_CLOSED)("GET %s: the owner still passes the gate", async (path) => {
    const r = await call("GET", path, "user_owner")
    // The data layer here is a fake, so a handler may fail later; the staff gate did not refuse.
    expect({ path, status: r.status === 403 || r.status === 401 ? r.status : "passed" }).toEqual({ path, status: "passed" })
  })
})

// Access audit 8, round 4 (review r3 finding 1): price preferences carry a free attribute/value pair, so a role-less
// account was able to read a customer-keyed preference through list, detail or `fields=value`. They now need
// customers.view on top of admin.read, like price lists; writes keep prices.edit.
const PRICE_PREFERENCE_READS: string[] = [
  "/admin/price-preferences",
  "/admin/price-preferences?fields=value",
  "/admin/price-preferences?fields=id,attribute,value",
  "/admin/price-preferences/ppref_1",
  "/admin/price-preferences/ppref_1?fields=value",
  "/admin/Price-Preferences/ppref_1/?fields=value",
]

describe("price preferences on the real Medusa router (round 4, finding 1)", () => {
  it.each(PRICE_PREFERENCE_READS)("GET %s: role-less and catalog callers are refused by the staff gate", async (path) => {
    for (const actor of ["user_roleless", "user_catalog"]) {
      for (const method of ["GET", "HEAD"]) {
        const r = await call(method, path, actor)
        expect({ actor, method, path, status: r.status }).toEqual({ actor, method, path, status: 403 })
        expect(r.text).not.toMatch(PERSONAL)
      }
    }
  })

  it.each(["user_owner", "user_manager", "user_support"])("%s (admin.read and customers.view) still reads them", async (actor) => {
    const list = await call("GET", "/admin/price-preferences?fields=id,attribute,value", actor)
    expect({ actor, status: list.status }).toEqual({ actor, status: 200 })
    expect(list.body.price_preferences[0]).toMatchObject({ id: "ppref_1", value: "cus_private" })
    const detail = await call("GET", "/admin/price-preferences/ppref_1?fields=value", actor)
    expect({ actor, status: detail.status }).toEqual({ actor, status: 200 })
    expect(detail.text).toContain("cus_private")
  })
})
