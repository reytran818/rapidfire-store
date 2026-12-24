import { composedAccessSnapshot } from "./access-snapshot-fixture"
import { dirname, join } from "node:path"
import { EventEmitter } from "node:events"
import { prepareListQuery } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { staffGate } from "../gate"
import { forgetRole } from "../role-lookup"
import { allowListCanRequest } from "../integration"
import { ROLES } from "../roles"
import { decide } from "./role-matrix"

// Owner question 75, answered 2026-12-05: every signed-in staff role reads the store record only (name, currencies,
// default sales channel, region and location ids), through a narrow rule like the own-account read. Medusa's Products
// screen reads it. Nothing else widens: no admin.read, and staff users, promotions, price lists, settings and store
// writes stay closed. Callers without admin.read never see the store's metadata.
const medusa = join(dirname(require.resolve("@medusajs/medusa/package.json")), "dist")
const storeConfig = require(join(medusa, "api/admin/stores/query-config.js"))
const listHandler = require(join(medusa, "api/admin/stores/route.js")).GET
const detailHandler = require(join(medusa, "api/admin/stores/[id]/route.js")).GET

const STORE = {
  id: "store_test",
  name: "Rapid Fire",
  default_sales_channel_id: "sc_test",
  default_region_id: "reg_test",
  default_location_id: "sloc_test",
  supported_currencies: [{ id: "stocur_test", currency_code: "usd", is_default: true, currency: { code: "usd", name: "US Dollar", symbol: "$" } }],
  metadata: { internal_note: "example-secret" },
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
}

async function storeRequest(role: string, path: "/admin/stores" | "/admin/stores/store_test", fields?: string, actorType = "user") {
  forgetRole()
  const detail = path !== "/admin/stores"
  const remoteQuery = jest.fn(async () => detail ? [structuredClone(STORE)] : { rows: [structuredClone(STORE)], metadata: { count: 1, skip: 0, take: 20 } })
  const service = {
    listStaffApiKeyRoles: async () => [{ role }], pendingStaffAccount: async () => null,
    staffAccessSnapshot: (id: string) => composedAccessSnapshot(() => service)(id), listStaffRoleAssignments: async () => [{ role }],
    listUsers: async () => [{ id: "user_test" }], createStaffAuditEntries: async () => ({ id: "audit_test" }),
  }
  const scope = { resolve: (key: string) => key === ContainerRegistrationKeys.REMOTE_QUERY ? remoteQuery : service }
  const config = detail ? storeConfig.retrieveTransformQueryConfig : storeConfig.listTransformQueryConfig
  const { remoteQueryConfig } = await prepareListQuery({ fields } as never, config)
  const query: Record<string, string> = fields === undefined ? {} : { fields }
  const req = {
    params: { id: "store_test" }, method: "GET", originalUrl: `${path}?${new URLSearchParams(query)}`,
    query, queryConfig: remoteQueryConfig, filterableFields: {}, scope, headers: {}, socket: {},
    auth_context: { actor_id: "user_test", actor_type: actorType },
  }
  let body: Record<string, unknown> | undefined
  const res = Object.assign(new EventEmitter(), { locals: {}, json: jest.fn((b: Record<string, unknown>) => { body = b; return res }), status: jest.fn() })
  res.status.mockReturnValue(res)
  let error: unknown
  await staffGate(req as never, res as never, ((err?: unknown) => { error = err }) as never)
  if (!error) await (detail ? detailHandler : listHandler)(req, res)
  return { error, body, remoteQuery }
}

const storeOf = (body: Record<string, unknown> | undefined) =>
  (body?.store ?? (body?.stores as unknown[] | undefined)?.[0]) as Record<string, unknown> | undefined

describe("every staff role reads the store record only (owner question 75)", () => {
  const people = ROLES.filter((r) => r !== "integration")

  it.each(people)("%s: GET /admin/stores and /admin/stores/:id pass the policy", (role) => {
    for (const path of ["/admin/stores", "/admin/stores/store_01ABCDEFGHJKMNPQ"]) {
      expect(`${role} ${path} ${decide({ name: role, role, unassigned: "read_only" }, "GET", path, {})}`).toBe(`${role} ${path} true`)
    }
    expect(decide({ name: "none", role: null, unassigned: "read_only" }, "GET", "/admin/stores", {})).toBe(true)
  })

  it.each(["catalog", "desk", "marketing", "growth", "content"])("%s reads name, currencies and default ids, never metadata", async (role) => {
    for (const path of ["/admin/stores", "/admin/stores/store_test"] as const) {
      for (const actor of ["user", "api-key"]) {
        const { error, body } = await storeRequest(role, path, undefined, actor)
        expect(error).toBeUndefined()
        const store = storeOf(body)
        expect(store).toMatchObject({ id: "store_test", name: "Rapid Fire", default_sales_channel_id: "sc_test", default_region_id: "reg_test", default_location_id: "sloc_test" })
        expect(store?.supported_currencies).toEqual(STORE.supported_currencies)
        expect(store).not.toHaveProperty("metadata")
        expect(JSON.stringify(body)).not.toContain("example-secret")
      }
    }
  })

  it("the dashboard's own field requests pass for catalog", async () => {
    for (const fields of [undefined, "+supported_currencies", "id,name,*supported_currencies"]) {
      const { error } = await storeRequest("catalog", "/admin/stores", fields)
      expect(error).toBeUndefined()
    }
  })

  it("an owner or manager (admin.read) still sees the metadata as before", async () => {
    for (const role of ["owner", "manager"]) {
      const { body } = await storeRequest(role, "/admin/stores")
      expect(storeOf(body)?.metadata).toEqual(STORE.metadata)
    }
  })

  it("a restricted caller cannot reach other data through the store projection", async () => {
    for (const fields of ["*default_sales_channel", "*default_region", "supported_currencies.currency.*", "*orders", "id,metadata.foo.bar"]) {
      const { error, remoteQuery } = await storeRequest("catalog", "/admin/stores", fields)
      if (fields === "supported_currencies.currency.*") { expect(error).toBeUndefined(); continue }
      expect(`${fields} ${(error as { type?: string } | undefined)?.type}`).toBe(`${fields} forbidden`)
      expect(remoteQuery).not.toHaveBeenCalled()
    }
  })

  it("nothing else widens: catalog stays out of staff users, promotions, price lists, settings and store writes", () => {
    const catalog = { name: "catalog", role: "catalog", unassigned: "read_only" as const }
    for (const [method, path] of [
      ["GET", "/admin/users"], ["GET", "/admin/users/user_01ABCDEFGHJKMNPQ"], ["GET", "/admin/promotions"], ["GET", "/admin/price-lists"],
      ["GET", "/admin/regions"], ["GET", "/admin/tax-regions"], ["GET", "/admin/api-keys"], ["GET", "/admin/invites"], ["GET", "/admin/notifications"],
      ["POST", "/admin/stores/store_01ABCDEFGHJKMNPQ"], ["DELETE", "/admin/stores/store_01ABCDEFGHJKMNPQ"], ["GET", "/admin/stores/store_01ABCDEFGHJKMNPQ/anything"],
    ]) {
      expect(`${method} ${path} ${decide(catalog, method, path, {})}`).toBe(`${method} ${path} false`)
    }
  })

  it("the content allow-list adds only the store record reads; integration keeps its exact contract", () => {
    expect(allowListCanRequest("content", "GET", "/admin/stores")).toBe(true)
    expect(allowListCanRequest("content", "GET", "/admin/stores/store_01ABCDEFGHJKMNPQ")).toBe(true)
    expect(allowListCanRequest("content", "POST", "/admin/stores/store_01ABCDEFGHJKMNPQ")).toBe(false)
    expect(allowListCanRequest("integration", "GET", "/admin/stores")).toBe(false)
  })
})
