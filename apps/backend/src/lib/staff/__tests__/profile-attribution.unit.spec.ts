import { composedAccessSnapshot } from "./access-snapshot-fixture"
import { dirname, join } from "node:path"
import { EventEmitter } from "node:events"
import { MedusaError } from "@medusajs/framework/utils"
import { refetchEntities, refetchEntity } from "@medusajs/framework/http"
import { staffGate } from "../gate"
import { forgetRole } from "../role-lookup"
import { GET as labList } from "../../../api/admin/lab-data/products/route"
import { GET as labDetail } from "../../../api/admin/lab-data/products/[product_id]/route"
import { loadProducts, toProductRecord } from "../../../workflows/lab-data/load-products"

jest.mock("../../../workflows/lab-data/load-products", () => ({
  ...jest.requireActual("../../../workflows/lab-data/load-products"), loadProducts: jest.fn(),
  // stock is not what this test is about: pass the page through (the lab-data list now reads the warehouse)
  loadProductStock: jest.fn(async (_container: unknown, products: unknown) => products),
}))
jest.mock("@medusajs/framework/http", () => ({
  ...jest.requireActual("@medusajs/framework/http"), refetchEntities: jest.fn(), refetchEntity: jest.fn(),
}))

const coreProducts = join(dirname(require.resolve("@medusajs/medusa/package.json")), "dist/api/admin/products")
const coreList = require(join(coreProducts, "route.js")).GET
const coreDetail = require(join(coreProducts, "[id]/route.js")).GET
const profile = { id: "sp_test", updated_by: "user_staff", data_source: "manual", lab_updated_at: "2026-10-01T00:00:00.000Z" }
const product = { id: "prod_test", title: "Test product", handle: "test-product", status: "published", strain_profile: profile }

type Handler = (req: never, res: never) => Promise<unknown>

async function call(role: string, actorType: string, path: string, handler: Handler, fields = "*strain_profile", allowed = true, method = "GET") {
  forgetRole()
  const service = {
    listStaffApiKeyRoles: async () => [{ role }],
    pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot(() => service)(id), listStaffRoleAssignments: async () => [{ role }],
    listUsers: async () => [{ id: "user_test" }],
    listCoaExtractions: async () => [],
    createStaffAuditEntries: async () => ({ id: "audit_test" }),
  }
  const req = {
    method, originalUrl: path, params: { id: product.id, product_id: product.id },
    query: { fields }, queryConfig: { fields: fields.split(","), pagination: { skip: 0, take: 10 } }, filterableFields: {},
    headers: {}, scope: { resolve: () => service }, auth_context: { actor_id: "user_test", actor_type: actorType },
  }
  const json = jest.fn()
  const res = Object.assign(new EventEmitter(), { locals: {}, json, status: jest.fn(), statusCode: 200 })
  res.status.mockReturnValue(res)
  let error: unknown
  await staffGate(req as never, res as never, ((err?: unknown) => { error = err }) as never)
  if (!allowed) {
    expect(error).toMatchObject({ type: MedusaError.Types.FORBIDDEN })
    return
  }
  expect(error).toBeUndefined()
  await handler(req as never, res as never)
  return json.mock.calls[0][0]
}

beforeEach(() => {
  jest.mocked(loadProducts).mockResolvedValue([toProductRecord(product, null)])
  jest.mocked(refetchEntities).mockResolvedValue({ data: [product], metadata: { count: 1, skip: 0, take: 10 } } as never)
  jest.mocked(refetchEntity).mockResolvedValue(product as never)
})

for (const actor of ["user", "api-key"]) {
  describe(`${actor} product profile attribution`, () => {
    it("enforces history and every Low stock read through the real gate", async () => {
      const handler: Handler = async (_req, res) => { (res as { json: (body: unknown) => void }).json({ counts: {}, total: 0 }) }
      for (const method of ["GET", "HEAD"]) {
        for (const role of ["desk", "marketing", "catalog"]) {
          for (const path of ["/admin/inventory-ops/movements?limit=100", "/admin/inventory-ops/movements/export", "/admin/inventory-ops/future-history"]) {
            await call(role, actor, path, handler, "", role === "catalog", method)
          }
          for (const path of ["/admin/inventory-ops/low-stock", "/admin/inventory-ops/low-stock/digest", "/admin/stock-alerts?product_ids=prod_test"]) {
            await call(role, actor, path, handler, "", true, method)
          }
        }
      }
    })

    for (const [path, handler, plural, key] of [
      ["/admin/lab-data/products", labList, true, "lab_meta"],
      ["/admin/lab-data/products/prod_test", labDetail, false, "lab_meta"],
      ["/admin/products", coreList, true, "strain_profile"],
      ["/admin/products/prod_test", coreDetail, false, "strain_profile"],
    ] as const) {
      it.each(["desk", "marketing", "catalog", "owner"])(`${path} protects the staff id for %s`, async (role) => {
        for (const fields of ["*strain_profile", "strain_profile.updated_by", "strain_profile.*"]) {
          const body = await call(role, actor, path, handler, fields)
          const value = (plural ? body.products[0] : body.product)[key]
          expect(value.data_source).toBe("manual")
          if (role === "desk" || role === "marketing") expect(value).not.toHaveProperty("updated_by")
          else expect(value.updated_by).toBe("user_staff")
          expect(profile.updated_by).toBe("user_staff") // Never mutate the source record.
        }
      })
    }

    it("keeps reservation staff ids and notes from callers without stock history", async () => {
      const reservation = { id: "resitem_test", quantity: 1, created_by: "user_staff", description: "note for staff" }
      const list: Handler = async (_req, res) => { (res as { json: (body: unknown) => void }).json({ reservations: [reservation] }) }
      for (const method of ["GET", "HEAD"]) {
        for (const role of ["desk", "marketing", "catalog"]) {
          await call(role, actor, "/admin/reservations?limit=5", list, "", role === "catalog", method)
          await call(role, actor, "/admin/reservations/resitem_test", list, "", role === "catalog", method)
        }
      }
      // Inventory-item reads can expand reservations: desk gets the item without the two fields, catalog keeps them.
      const items: Handler = async (_req, res) => {
        ;(res as { json: (body: unknown) => void }).json({ inventory_items: [{ id: "iitem_test", description: "item title", reservation_items: [reservation] }] })
      }
      const deskBody = await call("desk", actor, "/admin/inventory-items?fields=*reservation_items", items, "*reservation_items")
      expect(deskBody.inventory_items[0].description).toBe("item title")
      expect(deskBody.inventory_items[0].reservation_items[0]).toEqual({ id: "resitem_test", quantity: 1 })
      const catalogBody = await call("catalog", actor, "/admin/inventory-items?fields=*reservation_items", items, "*reservation_items")
      expect(catalogBody.inventory_items[0].reservation_items[0].created_by).toBe("user_staff")
      expect(reservation.created_by).toBe("user_staff")
    })

    it("strips reservation attribution under every relation name Medusa uses, however deep", async () => {
      const reservation = { id: "resitem_test", quantity: 1, created_by: "user_staff", description: "note for staff" }
      const nested: Handler = async (_req, res) => {
        ;(res as { json: (body: unknown) => void }).json({
          reservation,
          reservation_item: reservation,
          products: [{ variants: [{ inventory_items: [{ inventory: { reservation_items: [reservation] } }] }] }],
          stock_locations: [{ reservations: [reservation] }],
        })
      }
      const body = await call("desk", actor, "/admin/products", nested)
      const expected = { id: "resitem_test", quantity: 1 }
      expect(body.reservation).toEqual(expected)
      expect(body.reservation_item).toEqual(expected)
      expect(body.products[0].variants[0].inventory_items[0].inventory.reservation_items[0]).toEqual(expected)
      expect(body.stock_locations[0].reservations[0]).toEqual(expected)
    })

    it("protects profiles nested in other admin responses and array relations", async () => {
      const body = await call("desk", actor, "/admin/orders", async (_req, res) => {
        ;(res as { json: (body: unknown) => void }).json({ orders: [{ items: [{ product: { strain_profile: [profile] } }] }] })
      })
      expect(body.orders[0].items[0].product.strain_profile[0]).not.toHaveProperty("updated_by")
    })
  })
}
