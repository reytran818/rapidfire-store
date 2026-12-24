import { composedAccessSnapshot } from "./access-snapshot-fixture"
import { dirname, join } from "node:path"
import { readFileSync } from "node:fs"
import { EventEmitter } from "node:events"
import { prepareListQuery } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { staffGate } from "../gate"
import { forgetRole } from "../role-lookup"

const medusa = join(dirname(require.resolve("@medusajs/medusa/package.json")), "dist")
const links = join(dirname(require.resolve("@medusajs/link-modules/package.json")), "dist/definitions/readonly")
const regionConfig = require(join(medusa, "api/admin/regions/query-config.js")).listTransformQueryConfig
const regionHandler = require(join(medusa, "api/admin/regions/route.js")).GET
const productHandler = require(join(medusa, "api/admin/products/route.js")).GET
const productConfig = require(join(medusa, "api/admin/products/query-config.js")).listProductQueryConfig
const reservationConfig = require(join(medusa, "api/admin/reservations/query-config.js"))
const reservationHandler = require(join(medusa, "api/admin/reservations/route.js")).GET
const reservationDetailHandler = require(join(medusa, "api/admin/reservations/[id]/route.js")).GET

async function request(role: string, actorType: string, path: string, fields: string | undefined, config = regionConfig, handler = regionHandler, gateBeforeTransform = false, filters: Record<string, string> = {}) {
  forgetRole()
  const remoteQuery = jest.fn(async () => path === "/admin/reservations/res_test"
    ? [{ id: "res_test" }]
    : { rows: [], metadata: { count: 0, skip: 0, take: 20 } })
  const graph = jest.fn(async () => ({ data: [{ id: "optval_test" }], metadata: { count: 1, skip: 0, take: 20 } }))
  const service = {
    listStaffApiKeyRoles: async () => [{ role }], pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot(() => service)(id), listStaffRoleAssignments: async () => [{ role }],
    listUsers: async () => [{ id: "user_test" }], createStaffAuditEntries: async () => ({ id: "audit_test" }),
  }
  const scope = { resolve: (key: string) => key === ContainerRegistrationKeys.REMOTE_QUERY ? remoteQuery : key === ContainerRegistrationKeys.QUERY ? { graph } : service }
  const { remoteQueryConfig } = await prepareListQuery({ fields } as never, config)
  const query = { ...filters, ...(fields === undefined ? {} : { fields }) }
  const req = {
    params: { id: path.startsWith("/admin/reservations") ? "res_test" : "opt_test", value_id: "optval_test" },
    method: "GET", originalUrl: `${path}?${new URLSearchParams(query)}`,
    query, queryConfig: gateBeforeTransform ? undefined : remoteQueryConfig, filterableFields: filters, scope, headers: {}, socket: {},
    auth_context: { actor_id: "user_test", actor_type: actorType },
  }
  const res = Object.assign(new EventEmitter(), { locals: {}, json: jest.fn(), status: jest.fn() })
  res.status.mockReturnValue(res)
  let error: unknown
  await staffGate(req as never, res as never, ((err?: unknown) => { error = err }) as never)
  if (!error) {
    if (gateBeforeTransform) req.queryConfig = (await prepareListQuery(req.query as never, config)).remoteQueryConfig
    await handler(req, res)
  }
  return { error, remoteQuery, graph, finalFields: req.queryConfig?.fields }
}

it("keeps the complete installed Product Options products-section request for catalog staff", async () => {
  const dashboard = dirname(require.resolve("@medusajs/dashboard/package.json"))
  const source = readFileSync(join(dashboard, "src/routes/product-options/product-option-detail/components/product-option-product-section/product-option-product-section.tsx"), "utf8")
  const fields = "id,title,handle,thumbnail,status,*collection,*sales_channels,*product_options,variants.id"
  expect(source).toContain(`"${fields}"`)
  expect(source).toContain("option_id: productOptionId")
  for (const actor of ["user", "api-key"]) {
    for (const gateBeforeTransform of [false, true]) {
      const result = await request("catalog", actor, "/admin/products", fields, productConfig, productHandler, gateBeforeTransform, { option_id: "opt_test" })
      expect(result.error).toBeUndefined()
      expect(result.graph).toHaveBeenCalledTimes(1)
      expect(result.graph).toHaveBeenCalledWith(expect.objectContaining({
        entity: "product", filters: { option_id: "opt_test" },
        fields: expect.arrayContaining(["id", "title", "collection.id", "sales_channels.id", "variants.id"]),
      }), undefined)
      expect(result.finalFields!.some((field: string) => field.includes("*") || field.startsWith("product_options"))).toBe(false)
    }
  }
})

for (const actor of ["user", "api-key"]) {
  for (const [path, config, handler] of [
    ["/admin/reservations", reservationConfig.listTransformQueryConfig, reservationHandler],
    ["/admin/reservations/res_test", reservationConfig.retrieveTransformQueryConfig, reservationDetailHandler],
  ] as const) {
    it.each([
      "id,inventory_item.variants.product.sales_channels.orders.email",
      "*inventory_item.variants.product.sales_channels.orders",
      "inventory_item.*variants.product.sales_channels.*orders.email",
      "+inventory_item.variants.product.sales_channels.orders.shipping_address.address_1",
      "id,-inventory_item.variants.product.sales_channels.orders.email",
    ])(`blocks catalog ${actor} reverse customer projection %s at ${path}`, async (fields) => {
      for (const gateBeforeTransform of [false, true]) {
        const result = await request("catalog", actor, path, fields, config, handler, gateBeforeTransform)
        expect(result.error).toMatchObject({ type: "forbidden" })
        expect(result.remoteQuery).not.toHaveBeenCalled()
        expect(result.graph).not.toHaveBeenCalled()
      }
    })

    it(`keeps catalog ${actor} reservation defaults and reviewed inventory fields at ${path}`, async () => {
      for (const fields of [undefined, "id,quantity,inventory_item.sku", "*inventory_item", "id,inventory_item.*location_levels"]) {
        for (const gateBeforeTransform of [false, true]) {
          const result = await request("catalog", actor, path, fields, config, handler, gateBeforeTransform)
          expect({ fields, gateBeforeTransform, error: result.error }).toEqual({ fields, gateBeforeTransform, error: undefined })
          expect(result.remoteQuery).toHaveBeenCalledTimes(1)
          expect(result.finalFields!.some((field: string) => field.includes("*"))).toBe(false)
          expect(result.finalFields).toContain(fields === "id,quantity,inventory_item.sku" ? "quantity"
            : fields === "id,inventory_item.*location_levels" ? "inventory_item.location_levels.stocked_quantity" : "inventory_item.sku")
        }
      }
    })
  }
}

it("retains owner reservation access to reverse order projections", async () => {
  const fields = "id,inventory_item.variants.product.sales_channels.orders.email"
  const result = await request("owner", "user", "/admin/reservations", fields, reservationConfig.listTransformQueryConfig, reservationHandler)
  expect(result.error).toBeUndefined()
  expect(result.remoteQuery).toHaveBeenCalledTimes(1)
  expect(result.finalFields).toContain("inventory_item.variants.product.sales_channels.orders.email")
})

it("refuses reverse customer projections appended to the obsolete product-options relation", () => {
  const { restrictReadProjection } = require("../read-projections")
  expect(restrictReadProjection({ query: { fields: "id,*product_options,product_options.orders.email" } }, "/admin/products")).toBe(false)
})

it.each(["id,-orders.email", "id,-*orders", "id,-+orders.email"])("blocks replacement projection %s before core query transformation", async (fields) => {
  const result = await request("integration", "api-key", "/admin/regions", fields, regionConfig, regionHandler, true)
  expect(result.error).toMatchObject({ type: "forbidden" })
  expect(result.remoteQuery).not.toHaveBeenCalled()
})

it("pins the installed reverse relations and unrestricted region handler configuration", () => {
  expect(regionConfig.allowed).toBeUndefined()
  for (const name of ["order-region", "order-sales-channel"]) {
    const definition = require(join(links, `${name}.js`))
    expect(JSON.stringify(definition)).toContain("orders")
  }
})

for (const actor of ["user", "api-key"]) {
  it.each(["id,orders.id,orders.email,orders.shipping_address.address_1", "*orders", "+orders.email", "countries.region.orders.email"])(`blocks integration ${actor} region projection %s before query execution`, async (fields) => {
    const result = await request("integration", actor, "/admin/regions", fields)
    expect(result.error).toMatchObject({ type: "forbidden" })
    expect(result.remoteQuery).not.toHaveBeenCalled()
  })
  it.each(["integration", "catalog"])(`blocks %s ${actor} product expansion through sales-channel orders`, async (role) => {
    for (const fields of ["id,sales_channels.orders.email", "*sales_channels.orders", "variants.product.sales_channels.orders.shipping_address.*"]) {
      const result = await request(role, actor, "/admin/products", fields, productConfig, productHandler)
      expect(result.error).toMatchObject({ type: "forbidden" })
      expect(result.graph).not.toHaveBeenCalled()
      expect(result.remoteQuery).not.toHaveBeenCalled()
    }
  })
  it(`keeps integration ${actor} region defaults and permitted country fields`, async () => {
    for (const fields of [undefined, "id,name,countries.iso_2", "*countries"]) {
      const result = await request("integration", actor, "/admin/regions", fields)
      expect(result.error).toBeUndefined()
      expect(result.remoteQuery).toHaveBeenCalledTimes(1)
    }
  })
}

it("retains owner access to the installed nested relation", async () => {
  const result = await request("owner", "user", "/admin/regions", "id,orders.email")
  expect(result.error).toBeUndefined()
  expect(result.remoteQuery).toHaveBeenCalledTimes(1)
})

it.each([undefined, "*countries"])("checks fields after the installed transformer applies defaults to %s", async (fields) => {
  const result = await request("integration", "api-key", "/admin/regions", fields, regionConfig, regionHandler, true)
  expect(result.error).toBeUndefined()
  expect(result.finalFields).toContain("countries.iso_2")
  expect(result.finalFields!.some((field: string) => field.includes("*"))).toBe(false)
})

it("refuses unsafe later query-config assignments and keeps the checked alias", async () => {
  const { restrictReadProjection } = require("../read-projections")
  const req: { query: Record<string, unknown>; queryConfig?: { fields: string[] }; remoteQueryConfig?: { fields: string[] } } = { query: {} }
  expect(restrictReadProjection(req, "/admin/regions")).toBe(true)
  req.queryConfig = (await prepareListQuery({} as never, regionConfig)).remoteQueryConfig
  req.remoteQueryConfig = req.queryConfig
  expect(req.remoteQueryConfig).toBe(req.queryConfig)
  expect(req.remoteQueryConfig.fields).toContain("countries.iso_2")
  expect(() => { req.queryConfig = { fields: ["id", "orders.email"] } }).toThrow("field projection is restricted")
})

it("keeps the installed catalogue defaults and expands only reviewed scalar columns", async () => {
  const { restrictReadProjection } = require("../read-projections")
  for (const [family, key, path] of [
    ["products", "defaultAdminProductFields"], ["product-variants", "defaultAdminProductVariantFields"],
    ["product-options", "defaultAdminProductOptionsFields"],
    ["product-options", "defaultAdminProductOptionValuesFields", "/admin/product-options/opt_test/values"],
    ["product-options", "defaultAdminProductOptionValuesFields", "/admin/product-options/opt_test/values/optval_test"],
    ["product-categories", "defaults"], ["collections", "defaultAdminCollectionFields"],
    ["product-tags", "defaultAdminProductTagFields"], ["product-types", "defaultAdminProductTypeFields"],
    ["sales-channels", "defaultAdminSalesChannelFields"], ["stock-locations", "defaultAdminStockLocationFields"],
    ["inventory-items", "defaultAdminInventoryItemFields"], ["regions", "defaultAdminRegionFields"],
    ["price-lists", "adminPriceListRemoteQueryFields"],
    ["users", "defaultAdminUserFields"], ["shipping-profiles", "defaultAdminShippingProfileFields"],
    ["products", "defaultAdminProductsVariantFields", "/admin/products/prod_test/variants"],
    ["inventory-items", "defaultAdminLocationLevelFields", "/admin/inventory-items/iitem_test/location-levels"],
    ["price-lists", "adminPriceListPriceQueryFields", "/admin/price-lists/plist_test/prices"],
  ]) {
    const defaults = require(join(medusa, `api/admin/${family}/query-config.js`))[key]
    expect(defaults).toEqual(expect.any(Array))
    const { remoteQueryConfig } = await prepareListQuery({} as never, { defaults })
    const req = { queryConfig: remoteQueryConfig }
    expect({ family, allowed: restrictReadProjection(req, path ?? `/admin/${family}`) }).toEqual({ family, allowed: true })
    expect(req.queryConfig.fields.every((field: string) => !field.includes("*"))).toBe(true)
  }
})

it("rejects repeated and non-string transport projections before a query is executed", () => {
  const { restrictReadProjection } = require("../read-projections")
  expect(restrictReadProjection({ originalUrl: "/admin/regions?fields=id&fields=orders.email" }, "/admin/regions")).toBe(false)
  for (const fields of [["id", "orders.email"], { nested: "orders.email" }]) {
    expect(restrictReadProjection({ query: { fields } }, "/admin/regions")).toBe(false)
  }
})

it("permits reviewed option values on the nested product options route", () => {
  const { restrictReadProjection } = require("../read-projections")
  expect(restrictReadProjection({ query: { fields: "id,title,values.value" } }, "/admin/products/prod_test/options")).toBe(true)
})

it.each(["orders", "*", "*countries", "countries.*", "+countries.iso_2", "__proto__.orders.email", "constructor.orders.email"])("checks projection syntax %s before Medusa transforms it", (fields) => {
  const { restrictReadProjection } = require("../read-projections")
  const req = { query: { fields }, originalUrl: `/admin/regions?fields=${encodeURIComponent(fields)}` }
  const allowed = restrictReadProjection(req, "/admin/regions")
  expect(allowed).toBe(!/orders/.test(fields))
  if (allowed) expect(req.query.fields).not.toContain("*")
})

it.each([
  ["inventory/inventory-detail/constants.ts", "INVENTORY_DETAIL_FIELDS", "/admin/inventory-items/iitem_test"],
  ["product-variants/product-variant-detail/constants.ts", "VARIANT_DETAIL_FIELDS", "/admin/product-variants/variant_test"],
])("preserves the installed dashboard projection in %s", (file, constant, path) => {
  const { restrictReadProjection } = require("../read-projections")
  const dashboard = dirname(require.resolve("@medusajs/dashboard/package.json"))
  const source = readFileSync(join(dashboard, "src/routes", file), "utf8")
  const fields = source.match(new RegExp(`export const ${constant}\\s*=\\s*"([^"]+)"`))?.[1]
  expect(fields).toEqual(expect.any(String))
  const req = { query: { fields }, queryConfig: { fields: [] as string[] } }
  expect(restrictReadProjection(req, path)).toBe(true)
  expect(req.query.fields).not.toContain("*")
})

it("keeps the installed product variant table's computed inventory quantity", () => {
  const { restrictReadProjection } = require("../read-projections")
  const dashboard = dirname(require.resolve("@medusajs/dashboard/package.json"))
  const source = readFileSync(join(dashboard, "src/routes/products/product-detail/components/product-variant-section/product-variant-section.tsx"), "utf8")
  const fields = source.match(/fields:\s*"([^"]*inventory_quantity[^"]*)"/)?.[1]
  expect(fields).toEqual(expect.any(String))
  expect(restrictReadProjection({ query: { fields } }, "/admin/products/prod_test/variants")).toBe(true)
})

it("does not introduce handler-only computed quantities through a product wildcard", () => {
  const { restrictReadProjection } = require("../read-projections")
  const req = { queryConfig: { fields: ["variants.*"] } }
  expect(restrictReadProjection(req, "/admin/products")).toBe(true)
  expect(req.queryConfig.fields).not.toContain("variants.inventory_quantity")
  const variant = { queryConfig: { fields: ["id", "inventory_quantity"] } }
  expect(restrictReadProjection(variant, "/admin/product-variants")).toBe(true)
  expect(variant.queryConfig.fields).toContain("inventory_quantity")
})

it.each([
  ["/admin/inventory-items/iitem_test", "variants.product.sales_channels.orders.email"],
  ["/admin/product-variants/variant_test", "images.variants.product.sales_channels.orders.email"],
])("keeps reverse order projections closed through dashboard relations at %s", (path, fields) => {
  const { restrictReadProjection } = require("../read-projections")
  expect(restrictReadProjection({ query: { fields } }, path)).toBe(false)
})


it.each([
  ["", "listProductOptionsTransformQueryConfig", undefined],
  ["/[id]", "retrieveProductOptionsTransformQueryConfig", undefined],
  ["/[id]", "retrieveProductOptionsTransformQueryConfig", "-products"],
  ["/[id]/values", "listProductOptionValuesTransformQueryConfig", undefined],
  ["/[id]/values/[value_id]", "retrieveProductOptionValuesTransformQueryConfig", undefined],
])("keeps catalog Product Options reads at %s using %s with fields %s", async (suffix, key, fields) => {
  const config = require(join(medusa, "api/admin/product-options/query-config.js"))[key]
  const handler = require(join(medusa, `api/admin/product-options${suffix}/route.js`)).GET
  const path = `/admin/product-options${suffix.replace("[id]", "opt_test").replace("[value_id]", "optval_test")}`
  for (const actor of ["user", "api-key"]) {
    for (const gateBeforeTransform of [false, true]) {
      const result = await request("catalog", actor, path, fields, config, handler, gateBeforeTransform)
      expect(result.error).toBeUndefined()
      expect(result.graph).toHaveBeenCalledTimes(1)
      expect(result.finalFields!.some((field: string) => field.includes("*"))).toBe(false)
      if (fields === "-products") expect(result.finalFields!.some((field: string) => field.startsWith("products."))).toBe(false)
    }
  }
})

it.each([
  ["/admin/product-options", "products.sales_channels.orders.email"],
  ["/admin/product-options/opt_test/values", "option.products.sales_channels.orders.email"],
  ["/admin/product-options/opt_test/values/optval_test", "option.products.sales_channels.orders.email"],
])("refuses reverse customer projections through Product Options at %s", (path, fields) => {
  const { restrictReadProjection } = require("../read-projections")
  expect(restrictReadProjection({ query: { fields } }, path)).toBe(false)
})
