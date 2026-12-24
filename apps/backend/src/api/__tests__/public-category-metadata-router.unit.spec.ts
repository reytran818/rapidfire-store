import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { request as httpRequest, createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { configManager } from "@medusajs/framework/config"
import { ApiLoader } from "@medusajs/framework/http"
import { createMedusaContainer } from "@medusajs/framework/utils"
import { PUBLIC_CATEGORY_METADATA_KEYS } from "../../lib/public-metadata"

// The REAL Medusa ApiLoader loads the installed core store API (routes, query configs, validators, publishable-key
// middleware) plus this repository's own src/api/middlewares.ts, and requests go through Express. Only the data layer
// (query.graph) is a fake. A category response must carry only the allow-listed metadata keys, however it is asked for.

const SRC = join(__dirname, "..", "..")
const CORE_API = join(dirname(require.resolve("@medusajs/medusa/package.json")), "dist", "api")
const express = require("express")

jest.setTimeout(300_000)

const categoryMeta = () => ({
  hero_image: "https://cdn.example.com/flower.webp", highlight: "Top shelf",
  hero_image_dimensions: { url: "https://cdn.example.com/flower.webp", width: 2400, height: 1000 },
  brands: [{ slug: "brand-a", name: "Brand A" }], tiers: [{ slug: "top", name: "Top" }], subcategories: [{ slug: "jar", name: "Jar" }],
  legacy_id: "cat_legacy_secret", bases: ["b"], benefits: ["x"], denominations: ["1g"], units: ["g"], strain_types: ["indica"],
  hero_image_demo_store: { source_sha: "secret-hash" },
})
const PRIVATE = /cat_legacy_secret|secret-hash|hero_image_demo_store|"bases"|"benefits"|"denominations"|"units"|"strain_types"|low_stock_threshold/

const category = () => ({
  id: "pcat_1", name: "Flower", handle: "flower", description: "", parent_category_id: null, rank: 0,
  metadata: categoryMeta(),
  parent_category: { id: "pcat_0", name: "All", handle: "all", metadata: categoryMeta() },
  category_children: [{ id: "pcat_2", name: "Jars", handle: "jars", metadata: categoryMeta() }],
  products: [{ id: "prod_1", metadata: { unit: "g", low_stock_threshold: 4 } }],
})

const query = {
  graph: async (input: { entity: string }) => {
    switch (input.entity) {
      case "api_key":
        return { data: [{ id: "apk_1", token: "pk_test", revoked_at: null, sales_channels_link: [{ sales_channel_id: "sc_1" }] }] }
      case "product_category":
        return { data: [category()], metadata: { count: 1, skip: 0, take: 50 } }
      default:
        return { data: [], metadata: { count: 0, skip: 0, take: 20 } }
    }
  },
}

const loggedErrors: string[] = []
let server: Server
let fixture: string
let socketPath: string

beforeAll(async () => {
  fixture = mkdtempSync(join(tmpdir(), "rf-category-metadata-router-"))
  socketPath = join(fixture, "s.sock")
  const appApi = join(fixture, "api")
  mkdirSync(appApi, { recursive: true })
  writeFileSync(join(appApi, "middlewares.js"), `module.exports = require(${JSON.stringify(join(SRC, "api", "middlewares.ts"))})\n`)
  configManager.loadConfig({
    projectConfig: { http: { jwtSecret: "category-router-secret", cookieSecret: "x", adminCors: "", storeCors: "", authCors: "" } } as never,
    baseDir: fixture,
    throwOnValidationError: false,
  })
  const logger = { debug: () => undefined, info: () => undefined, warn: () => undefined, log: () => undefined,
    error: (...args: unknown[]) => { loggedErrors.push(args.map((a) => require("node:util").inspect(a, { depth: 4 })).join(" ")) } }
  const { asValue } = require("awilix")
  const container = createMedusaContainer()
  for (const [key, service] of Object.entries({ logger, configModule: configManager.config, query, featureFlagRouter: { isFeatureEnabled: () => false } })) {
    container.register(key, asValue(service))
  }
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

function get(path: string): Promise<{ status: number; text: string; body: Record<string, any> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath, method: "GET", path, headers: { "x-publishable-api-key": "pk_test" } }, (res) => {
      let text = ""
      res.on("data", (c) => (text += c))
      res.on("end", () => {
        let parsed: Record<string, any> = {}
        try { parsed = JSON.parse(text) } catch { parsed = { raw: text } }
        resolve({ status: res.statusCode ?? 0, text, body: parsed })
      })
    })
    req.on("error", reject)
    req.end()
  })
}

const expectPublic = (metadata: Record<string, unknown>) =>
  expect(Object.keys(metadata).sort()).toEqual([...PUBLIC_CATEGORY_METADATA_KEYS].sort())

describe("store category responses carry only allow-listed metadata (real Medusa router)", () => {
  it.each([
    "/store/product-categories?fields=+metadata",
    "/store/product-categories?fields=id,name,handle,description,+metadata,*category_children,*parent_category",
    "/store/Product-Categories/?fields=*",
  ])("GET %s", async (path) => {
    const r = await get(path)
    expect({ status: r.status, error: r.status === 200 ? null : `${r.text} ${loggedErrors.join("\n").slice(0, 2000)}` }).toEqual({ status: 200, error: null })
    expect(r.text).not.toMatch(PRIVATE)
    expectPublic(r.body.product_categories[0].metadata)
  })

  it("GET /store/product-categories/:id filters the category and its tree", async () => {
    const r = await get("/store/product-categories/pcat_1?fields=+metadata,*category_children,*parent_category")
    expect({ status: r.status, error: r.status === 200 ? null : `${r.text} ${loggedErrors.join("\n").slice(0, 2000)}` }).toEqual({ status: 200, error: null })
    expect(r.text).not.toMatch(PRIVATE)
    expectPublic(r.body.product_category.metadata)
    expect(r.body.product_category.metadata.tiers).toEqual([{ slug: "top", name: "Top" }])
  })
})
