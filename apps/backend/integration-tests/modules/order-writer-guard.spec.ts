import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { allowErasureWrites, installErasureWriteGuards } from "../../src/lib/data-requests/writer-guard"
import { recordKey } from "../../src/lib/data-requests/erasure-state"

jest.setTimeout(60000)

// The erasure writer guard wraps the order module's update methods. This runs it against the REAL order module
// service with every calling convention core-flows uses on it (see core-flows-call-shapes.unit.spec.ts:
// `updateOrders([{ id, ...}])`, `updateOrders(selector, update)`, `updateOrderLineItems([{ selector, data }])`,
// `updateOrderShippingMethods([{ id, ... }])`), so a change in Medusa's call shape fails here and not when staff edit
// an order. Runs in the default schema of its own database `${DB_TEMP_NAME}_order` (the runner creates it; verify drops it):
//   DB_USERNAME=... DB_PASSWORD=... DB_TEMP_NAME=rf_itest_<lane> npm run test:integration:modules -- order-writer-guard
moduleIntegrationTestRunner<any>({
  dbName: `${process.env.DB_TEMP_NAME}_order`,
  moduleName: "order",
  resolve: "@medusajs/order",
  moduleModels: Object.values(require("@medusajs/order/dist/models")) as any[],
  testSuite: ({ service }) => {
    describe("erasure writer guard on the real order module", () => {
      const suppressions: any[] = []
      const order: any = new Proxy({}, { get: (target: any, name: string) => target[name] ?? ((...args: any[]) => service[name](...args)) })
      const scope = {
        resolve: (key: string) => {
          if (key === "order") return order
          if (key === "emailLifecycle") return { listEmailSuppressions: async (f: any) => suppressions.filter((r) => f.email.includes(r.email)) }
          if (key === "locking") return { execute: async (_keys: any, fn: () => Promise<any>) => fn() }
          throw new Error("Module unavailable")
        },
      }
      beforeEach(() => installErasureWriteGuards(scope, ["order"]))
      afterEach(() => { suppressions.length = 0 })

      const address = { first_name: "Sample", last_name: "Fixture", address_1: "1 Example Way", city: "Example", province: "CA", postal_code: "90000", country_code: "us" }
      const make = async (customerId: string) => {
        const created = await service.createOrders({
          currency_code: "usd",
          email: "order@example.com",
          customer_id: customerId,
          shipping_address: address,
          items: [{ title: "Example", quantity: 1, unit_price: 10 }],
          shipping_methods: [{ name: "Standard", amount: 5 }],
        })
        const full = await service.retrieveOrder(created.id, { relations: ["items", "shipping_methods"] })
        return { id: created.id, lineId: full.items[0].id, methodId: full.shipping_methods[0].id }
      }

      it("saves order, line item and shipping method changes with every call shape core-flows uses", async () => {
        const { id, lineId, methodId } = await make("cus_live")
        await order.updateOrders(id, { email: "a@example.com" })
        await order.updateOrders([{ id, status: "pending", is_draft_order: false }])
        await order.updateOrders({ id: [id] }, { email: "b@example.com" })
        await order.updateOrders([{ id, email: "c@example.com" }])
        await order.updateOrderLineItems(lineId, { title: "Renamed" })
        await order.updateOrderLineItems([{ selector: { id: lineId }, data: { subtitle: "Sub" } }])
        await order.updateOrderLineItems({ id: lineId }, { product_title: "Product" })
        await order.updateOrderShippingMethods([{ id: methodId, name: "Express", amount: 7 }])
        const saved = await service.retrieveOrder(id, { relations: ["items", "shipping_methods"] })
        expect(saved.email).toBe("c@example.com")
        expect(saved.items[0]).toMatchObject({ title: "Renamed", subtitle: "Sub", product_title: "Product" })
        expect(saved.shipping_methods[0]).toMatchObject({ name: "Express" })
      })

      it("refuses writes for an erased customer's order, with a plain message, and leaves the rows alone", async () => {
        const { id, lineId, methodId } = await make("cus_gone")
        suppressions.push({ email: recordKey("cus_gone") })
        const refused = { type: "invalid_data", message: expect.stringContaining("removed") }
        await expect(order.updateOrders(id, { email: "z@example.com" })).rejects.toMatchObject(refused)
        await expect(order.updateOrders([{ id, email: "z@example.com" }])).rejects.toMatchObject(refused)
        await expect(order.updateOrders({ id: [id] }, { email: "z@example.com" })).rejects.toMatchObject(refused)
        // Line items and shipping methods carry no link to the customer, so an id-only edit holds nothing to protect;
        // what the guard must still do is read the unwrapped `{ selector, data }` and refuse a patch that names the id.
        await expect(order.updateOrderLineItems([{ selector: { id: lineId }, data: { metadata: { customer_id: "cus_gone" } } }])).rejects.toMatchObject(refused)
        await expect(order.updateOrderShippingMethods([{ id: methodId, metadata: { customer_id: "cus_gone" } }])).rejects.toMatchObject(refused)
        const saved = await service.retrieveOrder(id, { relations: ["items", "shipping_methods"] })
        expect(saved.email).toBe("order@example.com")
        expect(saved.shipping_methods[0].name).toBe("Standard")
        expect(saved.items[0].subtitle).toBeNull()
        await allowErasureWrites(() => order.updateOrders(id, { email: "erased@example.com" }))
        expect((await service.retrieveOrder(id)).email).toBe("erased@example.com")
      })
    })
  },
})
