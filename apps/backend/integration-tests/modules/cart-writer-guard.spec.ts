import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { allowErasureWrites, installErasureWriteGuards } from "../../src/lib/data-requests/writer-guard"
import { recordKey } from "../../src/lib/data-requests/erasure-state"

jest.setTimeout(60000)

// The erasure writer guard wraps the cart module's update methods. This runs it against the REAL cart module
// service (generated MikroORM methods, real transactions) with every calling convention core-flows uses, with and
// without a phone number, so a change in Medusa's call shape fails here and not at the shopper's address step.
// Runs in the default schema of its own database `${DB_TEMP_NAME}_cart` (the runner creates it; verify drops it):
//   DB_USERNAME=... DB_PASSWORD=... DB_TEMP_NAME=rf_itest_<lane> npm run test:integration:modules -- cart-writer-guard
moduleIntegrationTestRunner<any>({
  dbName: `${process.env.DB_TEMP_NAME}_cart`,
  moduleName: "cart",
  resolve: "@medusajs/cart",
  moduleModels: Object.values(require("@medusajs/cart/dist/models")) as any[],
  testSuite: ({ service }) => {
    describe("erasure writer guard on the real cart module", () => {
      const suppressions: any[] = []
      // The runner's `service` is a read-only proxy to the live module service (writes to it are lost), so the
      // guard is installed on a plain object that forwards every call to the real generated methods.
      const cart: any = new Proxy({}, { get: (target: any, name: string) => target[name] ?? ((...args: any[]) => service[name](...args)) })
      const scope = {
        resolve: (key: string) => {
          if (key === "cart") return cart
          if (key === "emailLifecycle") return { listEmailSuppressions: async (f: any) => suppressions.filter((r) => f.email.includes(r.email)) }
          if (key === "locking") return { execute: async (_keys: any, fn: () => Promise<any>) => fn() }
          throw new Error("Module unavailable")
        },
      }
      // The runner rebuilds the service for every test, so the guard is installed on each one.
      beforeEach(() => installErasureWriteGuards(scope, ["cart"]))
      afterEach(() => { suppressions.length = 0 })

      const address = { first_name: "Sample", last_name: "Fixture", address_1: "Example", city: "Example", province: "CA", postal_code: "90000", country_code: "us" }
      it.each([["omitted", {}], ["empty", { phone: "" }], ["supplied", { phone: "5550100000" }]])("saves an address and updates items with phone %s", async (_name, phone) => {
        const created = await service.createCarts({ currency_code: "usd", customer_id: "cus_live", items: [{ title: "Example", quantity: 1, unit_price: 1 }] })
        const [line] = await service.listLineItems({ cart_id: created.id })
        await cart.updateCarts(created.id, { shipping_address: { ...address, ...phone } })
        await cart.updateCarts({ id: created.id, email: "qa@example.com" })
        await cart.updateCarts([{ id: created.id, email: "qa2@example.com" }])
        await cart.updateLineItems(line.id, { quantity: 2 })
        await cart.updateLineItems({ cart_id: created.id }, { quantity: 3 })
        await cart.updateLineItems([{ selector: { id: line.id }, data: { quantity: 4 } }])
        const saved = await service.retrieveCart(created.id, { relations: ["shipping_address"] })
        expect(saved.shipping_address.address_1).toBe("Example")
        expect(saved.shipping_address.phone ?? "").toBe((phone as any).phone ?? "")
        expect(saved.email).toBe("qa2@example.com")
        expect((await service.listLineItems({ id: line.id }))[0].quantity).toBe(4)
      })

      it("refuses a write to a line item of an erased cart, with a plain message", async () => {
        const created = await service.createCarts({ currency_code: "usd", customer_id: "cus_gone", items: [{ title: "Example", quantity: 1, unit_price: 1 }] })
        const [line] = await service.listLineItems({ cart_id: created.id })
        suppressions.push({ email: recordKey(created.id) })
        await expect(cart.updateLineItems(line.id, { quantity: 9 })).rejects.toMatchObject({ type: "invalid_data", message: expect.stringContaining("removed") })
        await expect(cart.updateLineItems([{ selector: { id: line.id }, data: { quantity: 9 } }])).rejects.toMatchObject({ type: "invalid_data" })
        expect((await service.listLineItems({ id: line.id }))[0].quantity).toBe(1)
        await allowErasureWrites(() => cart.updateLineItems(line.id, { quantity: 2 }))
      })
    })
  },
})
