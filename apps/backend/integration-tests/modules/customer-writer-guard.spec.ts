import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { allowErasureWrites, installErasureWriteGuards } from "../../src/lib/data-requests/writer-guard"
import { recordKey } from "../../src/lib/data-requests/erasure-state"

jest.setTimeout(60000)

// The erasure writer guard wraps the customer module's update methods. This runs it against the REAL customer
// module service with every calling convention core-flows uses on it (see core-flows-call-shapes.unit.spec.ts:
// `updateCustomers(id, {...})`, `updateCustomers(selector, update)`, `updateCustomerAddresses(selector, update)` with
// an id list or a customer id list, `updateCustomerGroups(id, {...})`), so a change in Medusa's call shape fails here
// and not at the shopper's address book. Runs in the default schema of its own database `${DB_TEMP_NAME}_customer` (the runner creates it; verify drops it):
//   DB_USERNAME=... DB_PASSWORD=... DB_TEMP_NAME=rf_itest_<lane> npm run test:integration:modules -- customer-writer-guard
moduleIntegrationTestRunner<any>({
  dbName: `${process.env.DB_TEMP_NAME}_customer`,
  moduleName: "customer",
  resolve: "@medusajs/customer",
  moduleModels: Object.values(require("@medusajs/customer/dist/models")) as any[],
  testSuite: ({ service }) => {
    describe("erasure writer guard on the real customer module", () => {
      const suppressions: any[] = []
      const customer: any = new Proxy({}, { get: (target: any, name: string) => target[name] ?? ((...args: any[]) => service[name](...args)) })
      const scope = {
        resolve: (key: string) => {
          if (key === "customer") return customer
          if (key === "emailLifecycle") return { listEmailSuppressions: async (f: any) => suppressions.filter((r) => f.email.includes(r.email)) }
          if (key === "locking") return { execute: async (_keys: any, fn: () => Promise<any>) => fn() }
          throw new Error("Module unavailable")
        },
      }
      beforeEach(() => installErasureWriteGuards(scope, ["customer"]))
      afterEach(() => { suppressions.length = 0 })

      const address = { address_1: "1 Example Way", city: "Example", province: "CA", postal_code: "90000", country_code: "us" }
      const make = async (email: string) => {
        const created = await service.createCustomers({ email, first_name: "Sample", addresses: [{ ...address, is_default_shipping: true }] })
        const [first] = await service.listCustomerAddresses({ customer_id: created.id })
        return { created, address: first }
      }

      it("saves profile and address changes with every call shape core-flows uses", async () => {
        const { created, address: addr } = await make("shape@example.com")
        await customer.updateCustomers(created.id, { first_name: "A" })
        await customer.updateCustomers({ id: created.id }, { last_name: "B" })
        await customer.updateCustomers([created.id], { phone: "5550100000" })
        await customer.updateCustomerAddresses(addr.id, { address_1: "2 Example Way" })
        await customer.updateCustomerAddresses({ id: [addr.id] }, { is_default_billing: true })
        await customer.updateCustomerAddresses({ customer_id: [created.id], is_default_shipping: true }, { is_default_shipping: false })
        await customer.updateCustomerAddresses({ customer_id: created.id }, { city: "Elsewhere" })
        const group = await service.createCustomerGroups({ name: "Example group" })
        await customer.updateCustomerGroups(group.id, { name: "Renamed group", metadata: { a: 1 } })
        const saved = await service.retrieveCustomer(created.id, { relations: ["addresses"] })
        expect([saved.first_name, saved.last_name, saved.phone]).toEqual(["A", "B", "5550100000"])
        expect(saved.addresses[0]).toMatchObject({ address_1: "2 Example Way", city: "Elsewhere", is_default_billing: true, is_default_shipping: false })
        expect((await service.retrieveCustomerGroup(group.id)).name).toBe("Renamed group")
      })

      it("refuses writes for an erased customer, with a plain message, and leaves the rows alone", async () => {
        const { created, address: addr } = await make("gone@example.com")
        suppressions.push({ email: recordKey(created.id) })
        const refused = { type: "invalid_data", message: expect.stringContaining("removed") }
        await expect(customer.updateCustomers(created.id, { first_name: "Z" })).rejects.toMatchObject(refused)
        await expect(customer.updateCustomers({ id: created.id }, { first_name: "Z" })).rejects.toMatchObject(refused)
        await expect(customer.updateCustomerAddresses(addr.id, { city: "Z" })).rejects.toMatchObject(refused)
        await expect(customer.updateCustomerAddresses({ customer_id: [created.id] }, { is_default_shipping: false })).rejects.toMatchObject(refused)
        const saved = await service.retrieveCustomer(created.id, { relations: ["addresses"] })
        expect(saved.first_name).toBe("Sample")
        expect(saved.addresses[0].city).toBe("Example")
        await allowErasureWrites(() => customer.updateCustomers(created.id, { first_name: "Erased" }))
        expect((await service.retrieveCustomer(created.id)).first_name).toBe("Erased")
      })
    })
  },
})
