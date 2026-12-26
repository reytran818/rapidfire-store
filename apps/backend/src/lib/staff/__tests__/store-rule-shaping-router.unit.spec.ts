import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { request as httpRequest, createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { configManager } from "@medusajs/framework/config"
import { ApiLoader } from "@medusajs/framework/http"
import { createMedusaContainer } from "@medusajs/framework/utils"

// Access audit 8, round 3 (review REJECT on round 2, finding 1). The REAL Medusa ApiLoader loads the WHOLE installed
// core store API (routes, core middlewares, query configs, validators, publishable-key and customer authentication)
// plus this repository's staffRoutes (which register the /store response shaping), and requests go through Express.
// GET /store/shipping-options runs the INSTALLED `listShippingOptionsForCartWorkflow` unchanged: it adds
// `rules.attribute`, `rules.value` and `prices.price_rules.*` to the remote query itself. Only the data layer
// (query.graph, remoteQuery) is a fake. The planted eligible option carries a customer-valued exclusion rule
// (`customer_id ne cus_private`, which a cart without that customer satisfies) and a customer-specific price.

jest.mock("@medusajs/core-flows", () => {
  const actual = jest.requireActual("@medusajs/core-flows")
  return {
    ...actual,
    // The calculate route runs this first; the fulfillment provider call it makes is not under test. The response
    // shape it feeds (calculated_price) is the same one the route merges into the shipping option.
    calculateShippingOptionsPricesWorkflow: () => ({
      run: async () => ({ result: [{ id: "so_1", calculated_amount: 12.99, is_calculated_price_tax_inclusive: true }] }),
    }),
  }
})

const SRC = join(__dirname, "..", "..", "..")
const CORE_API = join(dirname(require.resolve("@medusajs/medusa/package.json")), "dist", "api")
const express = require("express")

jest.setTimeout(300_000)

const PERSONAL = /cus_private|buyer@example\.com|cusgroup_1/
const personalRules = () => [
  { id: "srule_1", attribute: "customer_id", operator: "ne", value: "cus_private" },
  { id: "srule_2", attribute: "customer.email", operator: "ne", value: "buyer@example.com" },
  { id: "srule_3", attribute: "customer.groups.id", operator: "nin", value: "cusgroup_1" },
]
const shippingPrices = () => [
  { id: "sprice_regular", currency_code: "usd", amount: 12.99, rules_count: 0, price_rules: [] },
  { id: "sprice_tier", currency_code: "usd", amount: 0, rules_count: 1, price_rules: [{ id: "pr_t", attribute: "item_total", operator: "gte", value: "149" }] },
  // A customer-specific shipping price: omitted whole, never emptied into an unconditional tier.
  { id: "sprice_personal", currency_code: "usd", amount: 1, rules_count: 1, price_rules: [{ id: "pr_c", attribute: "customer_id", operator: "eq", value: "cus_private" }] },
  { id: "sprice_group_tier", currency_code: "usd", amount: 2, rules_count: 2, price_rules: [{ id: "pr_g1", attribute: "item_total", operator: "gte", value: "99" }, { id: "pr_g2", attribute: "customer.groups.id", operator: "eq", value: "cusgroup_1" }] },
]
const optionData = () => ({ prices: [{ rules_count: 1, note: "Keep upright" }], rules: { courier: "van" }, price_rules: [{ attribute: "door", value: "back" }] })
const taxData = () => ({ prices: [{ rules_count: 2, note: "provider" }], rules: [{ attribute: "jurisdiction", value: "kept" }] })
const shippingOption = () => ({
  id: "so_1",
  name: "Standard Shipping",
  price_type: "flat",
  service_zone_id: "serzo_1",
  shipping_profile_id: "sp_1",
  provider_id: "manual_manual",
  // Round 5 (review r4 finding): provider data with pricing-like keys must come back byte for byte.
  data: optionData(),
  service_zone: { fulfillment_set_id: "fuset_1", fulfillment_set: { type: "shipping", location: { id: "sloc_1", address: { city: "Los Angeles" } } } },
  type: { id: "sotype_1", label: "Standard", description: "", code: "standard" },
  provider: { id: "manual_manual", is_enabled: true },
  rules: [
    { attribute: "enabled_in_store", operator: "eq", value: "true" },
    { attribute: "is_return", operator: "eq", value: "false" },
    ...personalRules(),
  ],
  calculated_price: { calculated_amount: 12.99, is_calculated_price_tax_inclusive: true },
  prices: shippingPrices(),
})

// Round 4 (review r3 finding 2): buyer and provider data that happens to use the words `rules` / `rules_count`.
const opaqueCart = () => ({
  id: "cart_opaque", sales_channel_id: "sc_1", region_id: "reg_1", currency_code: "usd", customer_id: null,
  metadata: { rules: { delivery_note: "Keep upright" }, rules_count: 1 },
  items: [{ id: "item_1", quantity: 1, metadata: { rules_count: 1, note: "Keep upright", rules: ["gift wrap"] },
    tax_lines: [{ id: "tl_1", code: "CA", rate: 0, data: taxData() }],
    variant: { id: "variant_1", prices: [{ id: "vp_plain", amount: 30, rules_count: 0 }, { id: "vp_hidden", amount: 20, rules_count: 1 }] } }],
  shipping_methods: [{ id: "sm_1", amount: 5, data: { rules: [{ attribute: "door", value: "back" }], rules_count: 2 },
    tax_lines: [{ id: "stl_1", code: "CA", rate: 0, data: taxData() }] }],
  payment_collection: { id: "paycol_1", payment_sessions: [{ id: "ps_1", provider_id: "pp_x", data: { rules: { k: "v" }, rules_count: 1, prices: [{ rules_count: 4 }] } }] },
})
jest.mock("../../pricing-rules/settings-store", () => ({
  loadDealsFeesSettings: async () => ({
    crypto_discount_enabled: true, crypto_discount_percent: 5, cashapp_fee_enabled: false, cashapp_fee_percent: 5,
    first_order_free_shipping_enabled: true, first_order_min_subtotal_cents: 4900,
  }),
}))

const remoteCalls: Array<{ entry: string; fields: string[]; raw: string }> = []
// remoteQueryObjectFromString nests relations as `{ fields: [...], <relation>: { fields: [...] } }`; flatten to dotted paths.
const flatten = (node: Record<string, any> | undefined, prefix = ""): string[] => {
  if (!node || typeof node !== "object") return []
  const out: string[] = (Array.isArray(node.fields) ? node.fields : []).map((f: string) => `${prefix}${f}`)
  for (const [key, child] of Object.entries(node)) {
    if (key === "fields" || key.startsWith("__") || !child || typeof child !== "object" || Array.isArray(child)) continue
    out.push(...flatten(child as Record<string, any>, `${prefix}${key}.`))
  }
  return out
}
const query = {
  graph: async (input: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => {
    switch (input.entity) {
      case "api_key":
        return { data: [{ id: "apk_1", token: "pk_test", revoked_at: null, sales_channels_link: [{ sales_channel_id: "sc_1" }] }] }
      case "cart":
        return { data: [{ id: "cart_1", sales_channel_id: "sc_1", region_id: "reg_1", currency_code: "usd", items: [], shipping_address: { country_code: "us" }, customer_id: null }] }
      case "sales_channels":
        return { data: [{ stock_locations: [{ id: "sloc_1", name: "Warehouse", fulfillment_sets: [{ id: "fuset_1" }] }] }] }
      case "shipping_option":
        return { data: [shippingOption()] }
      case "product":
        return { data: [{ id: "prod_1", title: "Product", variants: [{ id: "variant_1", prices: [
          { id: "price_regular", currency_code: "usd", amount: 30, rules_count: 0, price_list_id: null },
          { id: "price_region", currency_code: "usd", amount: 28, rules_count: 1, price_list_id: null },
          { id: "price_personal", currency_code: "usd", amount: 20, rules_count: 1, price_list_id: null },
        ] }] }], metadata: { count: 1, skip: 0, take: 20 } }
      default:
        return { data: [], metadata: { count: 0, skip: 0, take: 20 } }
    }
  },
}
const remoteQuery = async (queryObject: Record<string, unknown>) => {
  const root = (queryObject.__value ?? queryObject) as Record<string, any>
  // useRemoteQueryStep passes `{ entryPoint, fields, variables }`; older callers pass the nested object.
  const entry = typeof queryObject.entryPoint === "string" ? queryObject.entryPoint : Object.keys(root)[0]
  const fields = Array.isArray(queryObject.fields) ? (queryObject.fields as string[]) : flatten((root as Record<string, any>)[entry])
  remoteCalls.push({ entry, fields, raw: JSON.stringify(queryObject) })
  if (entry === "cart" && JSON.stringify(queryObject).includes("cart_opaque")) return [opaqueCart()]
  return entry === "shipping_options" ? [shippingOption()] : []
}

const loggedErrors: string[] = []
let server: Server
let fixture: string
let socketPath: string

beforeAll(async () => {
  fixture = mkdtempSync(join(tmpdir(), "rf-store-rules-router-"))
  socketPath = join(fixture, "s.sock")
  const appApi = join(fixture, "api")
  mkdirSync(appApi, { recursive: true })
  // The application's /store/deals-fees/rules route at its real path (round 4: its `rules` payload must survive).
  mkdirSync(join(appApi, "store/deals-fees/rules"), { recursive: true })
  writeFileSync(join(appApi, "store/deals-fees/rules/route.js"), `module.exports = require(${JSON.stringify(join(SRC, "api", "store", "deals-fees", "rules", "route.ts"))})\n`)
  writeFileSync(join(appApi, "middlewares.js"),
    `const { staffRoutes } = require(${JSON.stringify(join(SRC, "lib", "staff", "routes.ts"))})\n` +
    `module.exports = { default: { routes: staffRoutes } }\n`)
  configManager.loadConfig({
    projectConfig: { http: { jwtSecret: "store-router-secret", cookieSecret: "x", adminCors: "", storeCors: "", authCors: "" } } as never,
    baseDir: fixture,
    throwOnValidationError: false,
  })
  const logger = { debug: () => undefined, info: () => undefined, warn: () => undefined, log: () => undefined,
    error: (...args: unknown[]) => { loggedErrors.push(args.map((a) => require("node:util").inspect(a, { depth: 4 })).join(" ")) } }
  const services: Record<string, unknown> = {
    logger,
    configModule: configManager.config,
    query,
    remoteQuery,
    featureFlagRouter: { isFeatureEnabled: () => false },
  }
  // A real awilix container: the workflow runner scopes it, so a plain object would not do.
  const { asValue } = require("awilix")
  const container = createMedusaContainer()
  for (const [key, service] of Object.entries(services)) container.register(key, asValue(service))
  const app = express()
  app.use((req: { scope?: unknown }, _res: unknown, next: () => void) => { req.scope = container; next() })
  await new ApiLoader({ app, sourceDir: [CORE_API, appApi], container: container as never }).load()
  server = createServer(app)
  await new Promise<void>((resolve) => server.listen(socketPath, resolve))
})

afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  if (fixture) rmSync(fixture, { recursive: true, force: true })
})

function call(method: string, path: string, body?: unknown): Promise<{ status: number; text: string; body: Record<string, any> }> {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath, method, path, headers: {
      "x-publishable-api-key": "pk_test",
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

describe("store shipping options on the real Medusa router (round 2 finding 1)", () => {
  it("the installed workflow itself asks for the rule values, whatever fields says", async () => {
    remoteCalls.length = 0
    const r = await call("GET", "/store/shipping-options?cart_id=cart_1&fields=id")
    expect({ status: r.status, error: r.status === 200 ? null : `${r.text} ${loggedErrors.join("\n").slice(0, 3000)}` }).toEqual({ status: 200, error: null })
    // `fields=id` was asked; the workflow's own remote query still names the rule columns.
    const call0 = remoteCalls.find((c) => c.raw.includes("shipping_options"))
    expect({ entry: call0?.entry, fields: call0?.fields }).toEqual({ entry: "shipping_options", fields: expect.arrayContaining(["rules.attribute", "rules.value"]) })
    expect(call0?.raw).toMatch(/price_rules/)
  })

  it.each([
    "/store/shipping-options?cart_id=cart_1",
    "/store/shipping-options?cart_id=cart_1&fields=*prices,+prices.price_rules.value",
    "/store/Shipping-Options/?cart_id=cart_1",
  ])("GET %s: the eligible option is still offered, with no customer value", async (path) => {
    const r = await call("GET", path)
    expect(r.status).toBe(200)
    expect(r.text).not.toMatch(PERSONAL)
    const [option] = r.body.shipping_options
    // Offered and priced exactly as the workflow decided.
    expect(option.id).toBe("so_1")
    expect(option.amount).toBe(12.99)
    // Public rules survive, unknown attributes are dropped.
    expect(option.rules.map((rule: { attribute: string }) => rule.attribute).sort()).toEqual(["enabled_in_store", "is_return"])
    // Customer-conditioned prices are omitted whole; the regular price and the item_total tier stay for the tiers.
    expect(option.prices.map((price: { id: string }) => price.id)).toEqual(["sprice_regular", "sprice_tier"])
    expect(option.prices[1].price_rules).toEqual([{ id: "pr_t", attribute: "item_total", operator: "gte", value: "149" }])
  })

  it("POST /store/shipping-options/:id/calculate returns no customer rule or customer-conditioned price", async () => {
    const r = await call("POST", "/store/shipping-options/so_1/calculate?fields=*prices,+prices.price_rules.value,+prices.price_rules.attribute", { cart_id: "cart_1" })
    expect(r.status).toBe(200)
    expect(r.text).not.toMatch(PERSONAL)
    expect(r.body.shipping_option.amount).toBe(12.99)
    expect(r.body.shipping_option.prices.map((price: { id: string }) => price.id)).toEqual(["sprice_regular", "sprice_tier"])
  })

  it("the storefront tier reader sees the same tiers as before a customer price existed", async () => {
    const { shippingProgress } = require(join(SRC, "..", "..", "storefront", "src", "lib", "util", "shipping-progress.ts"))
    const r = await call("GET", "/store/shipping-options?cart_id=cart_1")
    const withoutPersonal = [{ ...shippingOption(), prices: shippingPrices().slice(0, 2) }]
    for (const itemTotal of [50, 100, 160]) {
      const shown = shippingProgress({ itemTotal, currencyCode: "usd", options: r.body.shipping_options })
      expect({ itemTotal, shown }).toEqual({ itemTotal, shown: shippingProgress({ itemTotal, currencyCode: "usd", options: withoutPersonal }) })
    }
    expect(shippingProgress({ itemTotal: 100, currencyCode: "usd", options: r.body.shipping_options })).not.toBeNull()
  })
})

describe("store product prices on the real Medusa router", () => {
  it("GET /store/products?fields=*variants.prices omits prices whose conditions cannot be shown", async () => {
    const r = await call("GET", "/store/products?fields=id,*variants.prices")
    expect(r.status).toBe(200)
    // Conditions are not projectable on the store (price_rules is not an allowed store field), so any rules_count above
    // zero is an undisclosed condition: only the unconditional price is returned.
    expect(r.body.products[0].variants[0].prices.map((p: { id: string }) => p.id)).toEqual(["price_regular"])
  })
})

describe("store responses keep opaque data byte for byte (round 4, review r3 finding 2)", () => {
  it("GET /store/carts/:id returns cart, line item, shipping method and payment session data unchanged", async () => {
    const r = await call("GET", "/store/carts/cart_opaque?fields=id,metadata,*items,items.metadata,*shipping_methods,shipping_methods.data,*payment_collection,*payment_collection.payment_sessions")
    expect(r.status).toBe(200)
    const planted = opaqueCart()
    expect(r.body.cart.metadata).toEqual(planted.metadata)
    expect(r.body.cart.items[0].metadata).toEqual(planted.items[0].metadata)
    expect(r.body.cart.shipping_methods[0].data).toEqual(planted.shipping_methods[0].data)
    expect(r.body.cart.payment_collection.payment_sessions[0].data).toEqual(planted.payment_collection.payment_sessions[0].data)
  })

  it("GET /store/carts/:id keeps line item and shipping method tax line data; a real price relation beside it is still shaped (round 5)", async () => {
    const r = await call("GET", "/store/carts/cart_opaque?fields=id,*items,*items.tax_lines,items.tax_lines.data,*items.variant,*items.variant.prices,*shipping_methods,*shipping_methods.tax_lines,shipping_methods.tax_lines.data")
    expect(r.status).toBe(200)
    expect(r.body.cart.items[0].tax_lines[0].data).toEqual(taxData())
    expect(r.body.cart.shipping_methods[0].tax_lines[0].data).toEqual(taxData())
    expect(r.body.cart.items[0].variant.prices.map((p: { id: string }) => p.id)).toEqual(["vp_plain"])
  })

  it("GET /store/shipping-options and POST calculate keep shipping option data byte for byte (round 5)", async () => {
    const list = await call("GET", "/store/shipping-options?cart_id=cart_1")
    expect(list.status).toBe(200)
    expect(list.body.shipping_options[0].data).toEqual(optionData())
    // Control: the real pricing relations on the same option are still shaped.
    expect(list.body.shipping_options[0].prices.map((price: { id: string }) => price.id)).toEqual(["sprice_regular", "sprice_tier"])
    expect(list.text).not.toMatch(PERSONAL)
    const calc = await call("POST", "/store/shipping-options/so_1/calculate?fields=*prices,+prices.price_rules.value,+data", { cart_id: "cart_1" })
    expect(calc.status).toBe(200)
    expect(calc.body.shipping_option.data).toEqual(optionData())
    expect(calc.body.shipping_option.prices.map((price: { id: string }) => price.id)).toEqual(["sprice_regular", "sprice_tier"])
  })

  it("GET /store/deals-fees/rules keeps its rules payload", async () => {
    const r = await call("GET", "/store/deals-fees/rules")
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ rules: { crypto_discount_percent: 5, cashapp_fee_percent: null, first_order_free_shipping: { min_subtotal_cents: 4900 }, store_credit: true } })
  })
})
