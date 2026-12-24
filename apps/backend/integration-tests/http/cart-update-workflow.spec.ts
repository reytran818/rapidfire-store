import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  createCartWorkflow,
  createCustomerAddressesWorkflow,
  createCustomersWorkflow,
  createOrderWorkflow,
  createProductsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  updateCartWorkflow,
  updateCustomerAddressesWorkflow,
  updateOrderWorkflow,
} from "@medusajs/core-flows"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { recordKey } from "../../src/lib/data-requests/erasure-state"

jest.setTimeout(180000)

// The real application, real modules and real store workflows (cart, customer address book and order edit) against a disposable database; nothing about
// `update*`, `list*` or `updateLineItems` is mocked. The erasure writer guard is installed by the app's own
// workflow discovery (src/workflows/data-requests/process-data-request.ts), exactly as in production, and
// `updateCartWorkflow` is what the shopper's address step runs. The runner creates the database named by
// DB_TEMP_NAME (and removes it afterwards), so give it a name that exists only for this run:
//   DB_USERNAME=... DB_PASSWORD=... DB_TEMP_NAME=rf_itest_<lane>_http npm run test:integration:http -- cart-update-workflow
// or `npm run verify -- --integration` (which passes `<DB_TEMP_NAME>_http`).
medusaIntegrationTestRunner({
  dbName: process.env.DB_TEMP_NAME,
  testSuite: ({ getContainer }) => {
    describe("updateCartWorkflow with the erasure writer guard installed", () => {
      const address = { first_name: "Sample", last_name: "Fixture", address_1: "1 Example Way", city: "Example", province: "CA", postal_code: "90000", country_code: "us" }

      // Created once in beforeAll: the runner snapshots the database after the suite's own hooks and restores that
      // snapshot before every test, so these rows exist in each one. A country belongs to one region only.
      let shared: { channelId: string; regionId: string; variantId: string }
      beforeAll(async () => {
        const container = getContainer()
        const { result: channels } = await createSalesChannelsWorkflow(container).run({ input: { salesChannelsData: [{ name: "Example channel" }] } })
        const { result: regions } = await createRegionsWorkflow(container).run({
          input: { regions: [{ name: "Example region", currency_code: "usd", countries: ["us"] }] },
        })
        const { result: products } = await createProductsWorkflow(container).run({
          input: {
            products: [{
              title: "Example product",
              status: "published" as any,
              options: [{ title: "Size", values: ["One"] }],
              sales_channels: [{ id: channels[0].id }],
              variants: [{ title: "One", options: { Size: "One" }, manage_inventory: false, prices: [{ amount: 10, currency_code: "usd" }] }],
            }],
          },
        })
        shared = { channelId: channels[0].id, regionId: regions[0].id, variantId: products[0].variants[0].id }
      })

      const buildCart = async (extra: Record<string, unknown> = {}) => {
        const container = getContainer()
        const { channelId, regionId, variantId } = shared
        const { result: cart } = await createCartWorkflow(container).run({
          input: {
            region_id: regionId,
            sales_channel_id: channelId,
            currency_code: "usd",
            items: [{ variant_id: variantId, quantity: 1 }],
            ...extra,
          },
        })
        return cart
      }

      const savedCart = async (id: string) => {
        const query = getContainer().resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({ entity: "cart", fields: ["id", "email", "shipping_address.*", "items.id", "items.quantity"], filters: { id } })
        return data[0] as any
      }

      it.each([
        ["without a phone number", {}],
        ["with an empty phone number", { phone: "" }],
        ["with a phone number", { phone: "5550100000" }],
      ])("saves a shipping address %s", async (_name, phone) => {
        const cart = await buildCart()
        await updateCartWorkflow(getContainer()).run({ input: { id: cart.id, shipping_address: { ...address, ...phone }, email: "qa@example.com" } })
        const saved = await savedCart(cart.id)
        expect(saved.shipping_address.address_1).toBe("1 Example Way")
        expect(saved.shipping_address.phone ?? "").toBe((phone as any).phone ?? "")
        expect(saved.email).toBe("qa@example.com")
        expect(saved.items).toHaveLength(1)
      })

      it("still refuses the same save once the cart's customer has been erased", async () => {
        const container = getContainer()
        const { result: customers } = await createCustomersWorkflow(container).run({ input: { customersData: [{ email: "erased@example.com", has_account: false }] } })
        const cart = await buildCart({ customer_id: customers[0].id })
        // The tombstone the erasure engine writes for a customer id (engine.ts upsertMarker).
        await (container.resolve("emailLifecycle") as any).createEmailSuppressions({ email: recordKey(customers[0].id), reason: "manual", source: `data-request:${customers[0].id}` })

        await expect(
          updateCartWorkflow(container).run({ input: { id: cart.id, shipping_address: address } }),
        ).rejects.toMatchObject({ message: expect.stringContaining("removed") })
        // The cart starts with an address row holding only the region's country; the refused save must not have filled it.
        expect((await savedCart(cart.id)).shipping_address?.address_1 ?? null).toBeNull()
      })

      // The tombstone the erasure engine writes for a record id (engine.ts upsertMarker).
      const tombstone = (id: string) =>
        (getContainer().resolve("emailLifecycle") as any).createEmailSuppressions({ email: recordKey(id), reason: "manual", source: `data-request:${id}` })

      describe("customer address book", () => {
        const newAddress = { first_name: "Sample", last_name: "Fixture", address_1: "1 Example Way", city: "Example", province: "CA", postal_code: "90000", country_code: "us" }
        const setup = async (email: string) => {
          const container = getContainer()
          const { result: customers } = await createCustomersWorkflow(container).run({ input: { customersData: [{ email, has_account: true }] } })
          const { result: addresses } = await createCustomerAddressesWorkflow(container).run({ input: { addresses: [{ ...newAddress, customer_id: customers[0].id }] } })
          return { customerId: customers[0].id, addressId: addresses[0].id }
        }
        const savedAddress = async (id: string) => {
          const query = getContainer().resolve(ContainerRegistrationKeys.QUERY)
          const { data } = await query.graph({ entity: "customer_address", fields: ["id", "address_1", "city", "is_default_shipping"], filters: { id } })
          return data[0] as any
        }

        it("saves an address change through updateCustomerAddressesWorkflow, with and without a default flag", async () => {
          const { addressId } = await setup("book@example.com")
          await updateCustomerAddressesWorkflow(getContainer()).run({ input: { selector: { id: addressId }, update: { address_1: "2 Example Way" } } })
          await updateCustomerAddressesWorkflow(getContainer()).run({ input: { selector: { id: addressId }, update: { is_default_shipping: true, city: "Elsewhere" } } })
          expect(await savedAddress(addressId)).toMatchObject({ address_1: "2 Example Way", city: "Elsewhere", is_default_shipping: true })
        })

        it("refuses the same change once the customer has been erased", async () => {
          const { customerId, addressId } = await setup("gone@example.com")
          await tombstone(customerId)
          await expect(
            updateCustomerAddressesWorkflow(getContainer()).run({ input: { selector: { id: addressId }, update: { address_1: "9 Example Way" } } }),
          ).rejects.toMatchObject({ message: expect.stringContaining("removed") })
          expect((await savedAddress(addressId)).address_1).toBe("1 Example Way")
        })
      })

      describe("order edit", () => {
        const placeOrder = async (customerId?: string) => {
          const { channelId, regionId, variantId } = shared
          const { result: order } = await createOrderWorkflow(getContainer()).run({
            input: {
              region_id: regionId,
              sales_channel_id: channelId,
              currency_code: "usd",
              email: "order@example.com",
              ...(customerId ? { customer_id: customerId } : {}),
              items: [{ variant_id: variantId, quantity: 1 }],
              shipping_address: address,
            } as any,
          })
          return order
        }
        const savedOrder = async (id: string) => {
          const query = getContainer().resolve(ContainerRegistrationKeys.QUERY)
          const { data } = await query.graph({ entity: "order", fields: ["id", "email", "metadata", "shipping_address.address_1"], filters: { id } })
          return data[0] as any
        }

        it("saves an order edit through updateOrderWorkflow", async () => {
          const order = await placeOrder()
          await updateOrderWorkflow(getContainer()).run({ input: { id: order.id, user_id: "user_example", shipping_address: { address_1: "5 Example Way" }, metadata: { note: "edited" } } as any })
          const saved = await savedOrder(order.id)
          expect(saved.shipping_address.address_1).toBe("5 Example Way")
          expect(saved.metadata).toMatchObject({ note: "edited" })
        })

        it("refuses the same edit once the order's customer has been erased", async () => {
          const { result: customers } = await createCustomersWorkflow(getContainer()).run({ input: { customersData: [{ email: "erased-order@example.com", has_account: true }] } })
          const order = await placeOrder(customers[0].id)
          await tombstone(customers[0].id)
          await expect(
            updateOrderWorkflow(getContainer()).run({ input: { id: order.id, user_id: "user_example", metadata: { note: "edited" } } as any }),
          ).rejects.toMatchObject({ message: expect.stringContaining("removed") })
          expect((await savedOrder(order.id)).metadata?.note).toBeUndefined()
        })
      })
    })
  },
})
