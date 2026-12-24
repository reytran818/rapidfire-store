import { composedAccessSnapshot } from "./access-snapshot-fixture"
import { dirname, join } from "node:path"
import { EventEmitter } from "node:events"
import { prepareRetrieveQuery, refetchEntity } from "@medusajs/framework/http"
import { updateProductsWorkflow } from "@medusajs/core-flows"
import { staffGate } from "../gate"
import { forgetRole, roleOf } from "../role-lookup"
import { restrictReadProjection } from "../read-projections"
import { assertStaffAuthorization } from "../../../modules/staff/authorization"

jest.mock("@medusajs/framework/http", () => ({
  ...jest.requireActual("@medusajs/framework/http"), refetchEntity: jest.fn(),
}))
jest.mock("@medusajs/core-flows", () => ({ updateProductsWorkflow: jest.fn() }))
// These fixtures never execute repository transactions.
jest.mock("../../../modules/staff/authorization", () => ({
  ...jest.requireActual("../../../modules/staff/authorization"), guardStaffTransactions: jest.fn(),
}))

const medusa = join(dirname(require.resolve("@medusajs/medusa/package.json")), "dist/api/admin")
const productConfig = require(join(medusa, "products/query-config.js")).retrieveProductQueryConfig
const updateProduct = require(join(medusa, "products/[id]/route.js")).POST
const run = jest.fn(async () => ({ result: [{ id: "prod_test" }] }))

beforeEach(() => {
  forgetRole()
  jest.clearAllMocks()
  jest.mocked(updateProductsWorkflow).mockReturnValue({ run } as never)
  jest.mocked(refetchEntity).mockResolvedValue({ id: "prod_test", title: "Test product" } as never)
})

async function request(role: string, actorType: string, fields: string | undefined, gateBeforeTransform: boolean, cachedRole?: string) {
  let storedRole = cachedRole ?? role
  const service = {
    listStaffApiKeyRoles: async () => [{ role: storedRole }], pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot(() => service)(id), listStaffRoleAssignments: async () => [{ role: storedRole }],
    listUsers: async () => [{ id: "user_test" }], createStaffAuditEntries: async () => ({ id: "audit_test" }),
  }
  const req = {
    method: "POST", originalUrl: `/admin/products/prod_test${fields === undefined ? "" : `?fields=${encodeURIComponent(fields)}`}`,
    query: { fields }, queryConfig: gateBeforeTransform ? undefined : (await prepareRetrieveQuery({ fields } as never, productConfig)).remoteQueryConfig,
    params: { id: "prod_test" }, body: { title: "Test product" }, validatedBody: { title: "Test product" },
    scope: { resolve: () => service }, headers: {}, socket: {}, auth_context: { actor_id: "user_test", actor_type: actorType },
  }
  const res = Object.assign(new EventEmitter(), { locals: {}, statusCode: 200, json: jest.fn(), status: jest.fn(), end: jest.fn() })
  res.status.mockReturnValue(res)
  // The gate wraps res.json with its response filters; assert on what reaches the transport.
  const sent = res.json
  if (cachedRole) {
    await roleOf(req.scope as never, "user_test")
    storedRole = role
  }
  let error: unknown
  await staffGate(req as never, res as never, (async (err?: unknown) => {
    error = err
    if (error) return
    if (gateBeforeTransform) req.queryConfig = (await prepareRetrieveQuery(req.query as never, productConfig)).remoteQueryConfig
    await updateProduct(req, res)
  }) as never)
  return { error, req, res: { json: sent } }
}

it.each(["user", "api-key"])("blocks catalog %s reverse projections before the installed update handler runs", async (actor) => {
  for (const fields of ["id,sales_channels.orders.email", "*sales_channels.orders", "id,-sales_channels.orders.email"]) {
    for (const before of [false, true]) {
      const result = await request("catalog", actor, fields, before)
      expect(result.error).toMatchObject({ type: "forbidden" })
      expect(run).not.toHaveBeenCalled()
      expect(refetchEntity).not.toHaveBeenCalled()
    }
  }
})

it.each([undefined, "id,title", "*sales_channels"])("keeps safe catalog update response fields %s", async (fields) => {
  for (const before of [false, true]) {
    const result = await request("catalog", "user", fields, before)
    expect(result.error).toBeUndefined()
    expect(result.res.json).toHaveBeenCalledWith({ product: { id: "prod_test", title: "Test product" } })
    expect(result.req.queryConfig!.fields.some((field: string) => field.includes("*"))).toBe(false)
  }
})

it("retains owner write response access", async () => {
  expect((await request("owner", "user", "id,sales_channels.orders.email", true)).error).toBeUndefined()
  expect(refetchEntity).toHaveBeenLastCalledWith(expect.objectContaining({ fields: ["id", "sales_channels.orders.email"] }))
})

it.each([false, true])("rechecks projections after a cached manager becomes catalog (gate before transform: %s)", async (before) => {
  const result = await request("catalog", "user", "id,sales_channels.orders.email", before, "manager")
  expect(result.error).toMatchObject({ type: "forbidden" })
  expect(run).not.toHaveBeenCalled()
  expect(refetchEntity).not.toHaveBeenCalled()
})

it("allows safe title updates after a cached manager becomes catalog", async () => {
  const result = await request("catalog", "user", "id,title", true, "manager")
  expect(result.error).toBeUndefined()
  expect(run).toHaveBeenCalledTimes(1)
  expect(result.res.json).toHaveBeenCalledWith({ product: { id: "prod_test", title: "Test product" } })
})

it.each(["user", "api-key"])("carries unrestricted customer projections into %s transaction authorization", async (actor) => {
  const execute = jest.fn(async () => [{ role: "catalog", metadata: {}, type: "secret", revoked_at: null }])
  run.mockImplementationOnce(async () => {
    await assertStaffAuthorization({ execute } as never)
    return { result: [{ id: "prod_test" }] }
  })
  await expect(request("manager", actor, "id,sales_channels.orders.email", true)).rejects.toMatchObject({ type: "forbidden" })
  expect(execute).toHaveBeenCalled()
  expect(refetchEntity).toHaveBeenCalledTimes(1)
  expect(refetchEntity).toHaveBeenCalledWith(expect.objectContaining({ fields: ["id"] }))
})

it.each([
  ["POST", "/admin/products/prod_test/variants", "products", "retrieveProductQueryConfig"],
  ["POST", "/admin/products/prod_test/variants/variant_test", "products", "retrieveProductQueryConfig"],
  ["DELETE", "/admin/products/prod_test/variants/variant_test", "products", "retrieveProductQueryConfig"],
  ["POST", "/admin/products/prod_test/options/batch", "products", "retrieveProductQueryConfig"],
  ["POST", "/admin/products/prod_test/variants/batch", "products", "retrieveVariantConfig"],
  ["POST", "/admin/inventory-items/iitem_test/location-levels", "inventory-items", "retrieveTransformQueryConfig"],
  ["POST", "/admin/inventory-items/iitem_test/location-levels/loc_test", "inventory-items", "retrieveTransformQueryConfig"],
  ["DELETE", "/admin/inventory-items/iitem_test/location-levels/loc_test", "inventory-items", "retrieveTransformQueryConfig"],
  ["POST", "/admin/inventory-items/iitem_test/location-levels/batch", "inventory-items", "retrieveLocationLevelsTransformQueryConfig"],
  ["POST", "/admin/product-options/opt_test/values/optval_test", "product-options", "retrieveProductOptionValuesTransformQueryConfig"],
])("uses the installed write response defaults for %s %s", async (method, path, family, key) => {
  const config = require(join(medusa, `${family}/query-config.js`))[key]
  expect(config).toBeDefined()
  const req = { method, queryConfig: (await prepareRetrieveQuery({} as never, config)).remoteQueryConfig }
  expect(restrictReadProjection(req, path)).toBe(true)
  expect(req.queryConfig.fields.some((field: string) => field.includes("*"))).toBe(false)
})
