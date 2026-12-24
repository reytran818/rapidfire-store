import fs from "fs"
import path from "path"
import middlewares from "../middlewares"
import { publicMetadataResponse } from "../../lib/public-metadata"

const storeDir = path.join(path.dirname(require.resolve("@medusajs/medusa/package.json")), "dist", "api", "store")

// A query-config that names a product or variant relation, at any depth ("products", "*variants", "items.product.id").
const PRODUCT_RELATION = /["'`](?:\*|[a-z_]+\.)*(?:products?|variants?)(?:["'`.]|$)/

function coveredPrefixes(): string[] {
  const out: string[] = []
  for (const route of middlewares.routes ?? []) {
    const methods = (route as { methods?: string[]; method?: string | string[] })
    const method = ([] as string[]).concat(methods.method ?? methods.methods ?? [])
    if (method.length && !method.includes("GET")) continue
    if (typeof route.matcher !== "string" || !(route.middlewares ?? []).includes(publicMetadataResponse as never)) continue
    out.push(route.matcher.replace(/\*$/, ""))
  }
  return out
}

describe("public product metadata allow-list covers every store route that can expand a product", () => {
  const dirs = fs.readdirSync(storeDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(storeDir, entry.name, "query-config.js")))
    .map((entry) => entry.name)
  const exposing = dirs.filter((dir) => PRODUCT_RELATION.test(fs.readFileSync(path.join(storeDir, dir, "query-config.js"), "utf8")))

  it("finds the routes Medusa exposes with a product relation", () => {
    expect(exposing).toEqual(expect.arrayContaining(["products", "product-variants", "collections", "product-categories", "carts", "orders"]))
  })

  it.each(exposing)("/store/%s has publicMetadataResponse on GET", (dir) => {
    const route = `/store/${dir}`
    expect(coveredPrefixes().some((prefix) => route === prefix || route.startsWith(prefix.endsWith("/") ? prefix : prefix + "/"))).toBe(true)
  })
})

// A query-config that names a category relation at any depth ("categories", "*parent_category", "products.categories.id").
const CATEGORY_RELATION = /["'`](?:\*|[a-z_]+\.)*(?:categories|category_children|parent_category)(?:["'`.]|$)/

describe("public category metadata allow-list covers every store route that can expand a category", () => {
  const dirs = fs.readdirSync(storeDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(storeDir, entry.name, "query-config.js")))
    .map((entry) => entry.name)
  const exposing = dirs.filter((dir) => CATEGORY_RELATION.test(fs.readFileSync(path.join(storeDir, dir, "query-config.js"), "utf8")))

  it("finds the category route Medusa exposes", () => {
    expect(exposing).toEqual(expect.arrayContaining(["product-categories"]))
  })

  it.each(exposing)("/store/%s has publicMetadataResponse on GET", (dir) => {
    const route = `/store/${dir}`
    expect(coveredPrefixes().some((prefix) => route === prefix || route.startsWith(prefix.endsWith("/") ? prefix : prefix + "/"))).toBe(true)
  })
})
