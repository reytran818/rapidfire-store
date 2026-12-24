import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  completeCartWorkflow,
  createApiKeysWorkflow,
  createCartWorkflow,
  createInventoryItemsWorkflow,
  createPaymentCollectionForCartWorkflow,
  createPaymentSessionsWorkflow,
  createProductsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  addShippingMethodToCartWorkflow,
  createShippingOptionsWorkflow,
  createShippingProfilesWorkflow,
  createStockLocationsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  updateCartWorkflow,
} from "@medusajs/core-flows"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createAgeVerification } from "../../src/lib/age-verification"
import { assertCartPricedForPayment } from "../../src/lib/pricing-rules/pre-money"

jest.setTimeout(240000)

// The real application, the real completeCartWorkflow with its validate, beforePaymentAuthorization and orderCreated
// hooks, the real inventory and staff modules, the real store HTTP routes and a disposable database (DB_TEMP_NAME names
// it; the runner creates and removes it). Run:
//   DB_USERNAME=... DB_PASSWORD=... DB_TEMP_NAME=rf_itest_<lane>_http npm run test:integration:http -- pool-oversell
// Pool: one half-gram inventory item holding 48 units. An eighth draws 7 units, a half draws 28. Three eighths + one
// half = 49 units asked for, 1 more than the pool holds, while each line alone fits.
process.env.ALLOW_TEST_PAYMENT_PROVIDER = "true"
const SECRET = process.env.AGE_VERIFICATION_SECRET ?? "pool-oversell-test-secret"
process.env.AGE_VERIFICATION_SECRET = SECRET

medusaIntegrationTestRunner({
  dbName: process.env.DB_TEMP_NAME,
  testSuite: ({ getContainer, api }) => {
    describe("completeCartWorkflow and a shared pool asked for more than it holds", () => {
      let shared: { profileId: string; publishableKey: string; shippingOptionId: string; channelId: string; regionId: string; locationId: string; poolId: string; eighth: string; half: string }

      beforeAll(async () => {
        const container = getContainer()
        const { result: channels } = await createSalesChannelsWorkflow(container).run({ input: { salesChannelsData: [{ name: "Example channel" }] } })
        const { result: locations } = await createStockLocationsWorkflow(container).run({ input: { locations: [{ name: "Rapidfire Warehouse" }] } })
        await linkSalesChannelsToStockLocationWorkflow(container).run({ input: { id: locations[0].id, add: [channels[0].id] } })
        const { result: regions } = await createRegionsWorkflow(container).run({
          input: { regions: [{ name: "Example region", currency_code: "usd", countries: ["us"], payment_providers: ["pp_system_default"] }] },
        })
        const { result: profiles } = await createShippingProfilesWorkflow(container).run({ input: { data: [{ name: "Default", type: "default" }] } })
        const fulfillment = container.resolve(Modules.FULFILLMENT) as any
        const set = await fulfillment.createFulfillmentSets({
          name: "Example delivery",
          type: "shipping",
          service_zones: [{ name: "Example zone", geo_zones: [{ country_code: "us", type: "country" }] }],
        })
        const link = container.resolve(ContainerRegistrationKeys.LINK) as any
        await link.create([
          { [Modules.STOCK_LOCATION]: { stock_location_id: locations[0].id }, [Modules.FULFILLMENT]: { fulfillment_set_id: set.id } },
          { [Modules.STOCK_LOCATION]: { stock_location_id: locations[0].id }, [Modules.FULFILLMENT]: { fulfillment_provider_id: "manual_manual" } },
        ])
        const { result: options } = await createShippingOptionsWorkflow(container).run({
          input: [{
            name: "Standard Shipping",
            price_type: "flat",
            provider_id: "manual_manual",
            service_zone_id: set.service_zones[0].id,
            shipping_profile_id: profiles[0].id,
            type: { label: "Standard", description: "Standard", code: "standard" },
            prices: [{ currency_code: "usd", amount: 10 }],
            rules: [
              { attribute: "enabled_in_store", value: "true", operator: "eq" },
              { attribute: "is_return", value: "false", operator: "eq" },
            ],
          }],
        })
        const { result: items } = await createInventoryItemsWorkflow(container).run({
          input: {
            items: [{ sku: "example-pool", metadata: { stock_unit: "half_gram" }, location_levels: [{ location_id: locations[0].id, stocked_quantity: 48 }] }],
          },
        })
        const { result: products } = await createProductsWorkflow(container).run({
          input: {
            products: [{
              title: "Example Flower",
              status: "published" as any,
              shipping_profile_id: profiles[0].id,
              options: [{ title: "Size", values: ["1/8", "1/2"] }],
              sales_channels: [{ id: channels[0].id }],
              variants: [
                { title: "1/8", sku: "ex-eighth", options: { Size: "1/8" }, manage_inventory: true, inventory_items: [{ inventory_item_id: items[0].id, required_quantity: 7 }], prices: [{ amount: 30, currency_code: "usd" }] },
                { title: "1/2", sku: "ex-half", options: { Size: "1/2" }, manage_inventory: true, inventory_items: [{ inventory_item_id: items[0].id, required_quantity: 28 }], prices: [{ amount: 90, currency_code: "usd" }] },
              ],
            }],
          },
        })
        const [eighth, half] = products[0].variants
        const { result: keys } = await createApiKeysWorkflow(container).run({ input: { api_keys: [{ title: "Example", type: "publishable", created_by: "" }] } })
        await linkSalesChannelsToApiKeyWorkflow(container).run({ input: { id: keys[0].id, add: [channels[0].id] } })
        shared = { profileId: profiles[0].id, publishableKey: keys[0].token, shippingOptionId: options[0].id, channelId: channels[0].id, regionId: regions[0].id, locationId: locations[0].id, poolId: items[0].id, eighth: eighth.id, half: half.id }
      })

      const newCart = async (lines: Array<{ variant_id: string; quantity: number }>, options: { session?: boolean } = {}) => {
        const container = getContainer()
        const { result: cart } = await createCartWorkflow(container).run({
          input: { region_id: shared.regionId, sales_channel_id: shared.channelId, currency_code: "usd", email: "buyer@example.com", items: lines },
        })
        await updateCartWorkflow(container).run({
          input: { id: cart.id, metadata: { age_verification: createAgeVerification(cart.id, "1990-05-17", new Date(), SECRET) } },
        })
        await addShippingMethodToCartWorkflow(container).run({ input: { cart_id: cart.id, options: [{ id: shared.shippingOptionId }] } })
        await createPaymentCollectionForCartWorkflow(container).run({ input: { cart_id: cart.id } })
        const query = container.resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({ entity: "cart", fields: ["id", "payment_collection.id"], filters: { id: cart.id } })
        const collectionId = (data[0] as any).payment_collection.id as string
        if (options.session !== false) {
          await createPaymentSessionsWorkflow(container).run({ input: { payment_collection_id: collectionId, provider_id: "pp_system_default" } })
        }
        return { id: cart.id, collectionId }
      }

      // Marks the cart's session authorized: the money-moved state the validate hook sees for a held payment.
      const authorize = async (collectionId: string) => {
        const payment = getContainer().resolve(Modules.PAYMENT) as any
        const [session] = await payment.listPaymentSessions({ payment_collection_id: collectionId })
        await payment.updatePaymentSession({ id: session.id, status: "authorized", currency_code: "usd", amount: session.amount, data: session.data })
      }

      const level = async () => {
        const query = getContainer().resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({
          entity: "inventory_level",
          fields: ["stocked_quantity", "reserved_quantity"],
          filters: { inventory_item_id: shared.poolId, location_id: shared.locationId },
        })
        const row = data[0] as { stocked_quantity: number; reserved_quantity: number }
        return { stocked: Number(row.stocked_quantity), reserved: Number(row.reserved_quantity) }
      }

      const count = async (entity: string) => {
        const query = getContainer().resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({ entity, fields: ["id"] })
        return data.length
      }

      // throwOnError false: the workflow's own errors are read from the run instead of being rethrown.
      const complete = async (id: string) => (await completeCartWorkflow(getContainer()).run({ input: { id }, throwOnError: false })) as any
      const errorText = (run: any) => (run.errors ?? []).map((e: any) => e.error?.message).join(" ")

      const staffEvents = (emit: jest.SpyInstance) =>
        emit.mock.calls.map(([e]) => e as any).filter((e) => e?.name === "crypto-payment.staff-action-required")

      const orderNotes = async (orderId: string) => {
        const staff = getContainer().resolve("staff") as any
        return (await staff.listStaffNotes({ target_type: "order", target_id: orderId })) as Array<{ kind: string; body: string }>
      }

      const oversold = () => [
        { variant_id: shared.eighth, quantity: 3 },
        { variant_id: shared.half, quantity: 1 },
      ]
      // 2 eighths + 1 half = 42 units: fits the pool of 48, so the validate hook passes it.
      const fitting = () => [
        { variant_id: shared.eighth, quantity: 2 },
        { variant_id: shared.half, quantity: 1 },
      ]

      // Lowers the pool to 40 right before the reservation step runs, as another cart's reservation landing between the
      // validate hook's read and the reservation would. Each line (14, 28) still fits alone; the sum (42) does not.
      const raceBeforeReservation = () => {
        const inventory = getContainer().resolve(Modules.INVENTORY) as any
        const original = inventory.createReservationItems.bind(inventory)
        return jest.spyOn(inventory, "createReservationItems").mockImplementation(async (...args: any[]) => {
          const [row] = await inventory.listInventoryLevels({ inventory_item_id: shared.poolId, location_id: shared.locationId })
          await inventory.updateInventoryLevels([{ id: row.id, inventory_item_id: shared.poolId, location_id: shared.locationId, stocked_quantity: 40 }])
          return original(...args)
        })
      }

      it("refuses the oversold cart through the real payment-session route, and at completion, with nothing reserved", async () => {
        const { id, collectionId } = await newCart(oversold(), { session: false })
        const response = await api.post(
          `/store/payment-collections/${collectionId}/payment-sessions`,
          { provider_id: "pp_system_default" },
          { headers: { "x-publishable-api-key": shared.publishableKey }, validateStatus: () => true }
        )
        expect(response.status).toBe(400)
        expect(response.data.message).toMatch(/Example Flower.*lower a quantity or remove one/)

        await createPaymentSessionsWorkflow(getContainer()).run({ input: { payment_collection_id: collectionId, provider_id: "pp_system_default" } })
        const run = await complete(id)
        expect(errorText(run)).toMatch(/Example Flower.*lower a quantity or remove one/)
        expect(run.result?.id).toBeUndefined()
        expect(await level()).toEqual({ stocked: 48, reserved: 0 })
        expect(await count("order")).toBe(0)
      })

      it("accepts a cart that fits and reserves it", async () => {
        const { id } = await newCart(fitting())
        const run = await complete(id)
        expect(run.errors ?? []).toEqual([])
        expect(run.result.id).toBeTruthy()
        expect(await level()).toEqual({ stocked: 48, reserved: 42 })
        // The orderCreated hook records the check for every order: a hidden marker when nothing was wrong, no alert.
        expect(await orderNotes(run.result.id)).toEqual([expect.objectContaining({ kind: "stock_ok" })])
      })

      it("a single line over the stock is refused while unpaid, and a paid one fails in Medusa's own reservation with the not-placed alert", async () => {
        const container = getContainer()
        // Medusa refuses an oversized line at add time, so the stock drops after the lines are in the bag: 28 units asked, 20 left.
        const single = [{ variant_id: shared.half, quantity: 1 }]
        const unpaid = await newCart(single)
        const paid = await newCart(single)
        const inventory = container.resolve(Modules.INVENTORY) as any
        const [row] = await inventory.listInventoryLevels({ inventory_item_id: shared.poolId, location_id: shared.locationId })
        await inventory.updateInventoryLevels([{ id: row.id, inventory_item_id: shared.poolId, location_id: shared.locationId, stocked_quantity: 20 }])
        expect(errorText(await complete(unpaid.id))).toMatch(/Example Flower.*more than we have/)

        const bus = container.resolve(Modules.EVENT_BUS) as { emit: (...a: any[]) => Promise<unknown> }
        const emit = jest.spyOn(bus, "emit")
        await authorize(paid.collectionId)
        const run = await complete(paid.id)
        expect(errorText(run)).toMatch(/Not enough stock available/)
        expect(await count("order")).toBe(0)
        const alerts = staffEvents(emit)
        expect(alerts).toHaveLength(1)
        expect(alerts[0].data).toEqual(expect.objectContaining({ kind: "paid_cart_stock_not_placed", cart_id: paid.id, order_id: null }))
        emit.mockRestore()
      })

      it("places a paid oversold cart, alerts once with the order id, records a staff note, and fulfilment then takes stocked below zero", async () => {
        const container = getContainer()
        const bus = container.resolve(Modules.EVENT_BUS) as { emit: (...a: any[]) => Promise<unknown> }
        const emit = jest.spyOn(bus, "emit")
        const { id, collectionId } = await newCart(oversold())
        await authorize(collectionId)
        const run = await complete(id)
        expect(run.errors ?? []).toEqual([])
        const orderId = run.result.id as string
        const alerts = staffEvents(emit)
        expect(alerts).toHaveLength(1)
        expect(alerts[0].data).toEqual(expect.objectContaining({ kind: "order_pool_oversold", cart_id: id, order_id: orderId }))
        const notes = await orderNotes(orderId)
        expect(notes).toEqual([expect.objectContaining({ kind: "system" })])
        expect(notes[0].body).toContain("Example Flower")
        const after = await level()
        expect(after.reserved - after.stocked).toBe(1)

        // A replay of the placed order is not refused and does not alert again.
        const replay = await complete(id)
        expect(replay.errors ?? []).toEqual([])
        expect(replay.result.id).toBe(orderId)
        expect(staffEvents(emit)).toHaveLength(1)

        // Fulfilment (prepareInventoryUpdate) subtracts the order's units from stocked and deletes the reservation through
        // adjustInventoryLevelsStep, which calls this module method; it has no floor. Called directly here.
        await (container.resolve(Modules.INVENTORY) as any).adjustInventory(shared.poolId, shared.locationId, -49)
        expect((await level()).stocked).toBeLessThan(0)
        emit.mockRestore()
      })

      it("a pool where any variant allows backorder is not judged, even for a bag with only ordinary sizes (read through the real inventory-item link)", async () => {
        const container = getContainer()
        const { result: items } = await createInventoryItemsWorkflow(container).run({
          input: { items: [{ sku: "backorder-pool", location_levels: [{ location_id: shared.locationId, stocked_quantity: 10 }] }] },
        })
        const { result: products } = await createProductsWorkflow(container).run({
          input: {
            products: [{
              title: "Backorder Flower",
              status: "published" as any,
              shipping_profile_id: shared.profileId,
              options: [{ title: "Size", values: ["a", "b", "c"] }],
              sales_channels: [{ id: shared.channelId }],
              variants: [
                { title: "a", sku: "bo-a", options: { Size: "a" }, manage_inventory: true, inventory_items: [{ inventory_item_id: items[0].id, required_quantity: 1 }], prices: [{ amount: 5, currency_code: "usd" }] },
                { title: "b", sku: "bo-b", options: { Size: "b" }, manage_inventory: true, inventory_items: [{ inventory_item_id: items[0].id, required_quantity: 1 }], prices: [{ amount: 5, currency_code: "usd" }] },
                { title: "c", sku: "bo-c", options: { Size: "c" }, manage_inventory: true, allow_backorder: true, inventory_items: [{ inventory_item_id: items[0].id, required_quantity: 1 }], prices: [{ amount: 5, currency_code: "usd" }] },
              ],
            }],
          },
        })
        const [a, b] = products[0].variants
        // 6 + 6 = 12 on a pool of 10, in a bag that holds no backorder size.
        const { id } = await newCart([{ variant_id: a.id, quantity: 6 }, { variant_id: b.id, quantity: 6 }])
        const run = await complete(id)
        expect(run.errors ?? []).toEqual([])
        expect(run.result.id).toBeTruthy()
      })

      it("the race: an unpaid cart that passed the validate hook but reserved past the pool is refused after reservation, and compensation removes the order and the reservation", async () => {
        const race = raceBeforeReservation()
        const { id } = await newCart(fitting())
        const run = await complete(id)
        race.mockRestore()
        expect(errorText(run)).toMatch(/Example Flower.*lower a quantity or remove one/)
        expect(run.result?.id).toBeUndefined()
        expect(await count("order")).toBe(0)
        expect(await count("reservation_item")).toBe(0)
        expect(await level()).toEqual({ stocked: 40, reserved: 0 })
      })

      it("the same race with money held: the order stays, staff are alerted with the order id and the order carries the record", async () => {
        const container = getContainer()
        const bus = container.resolve(Modules.EVENT_BUS) as { emit: (...a: any[]) => Promise<unknown> }
        const emit = jest.spyOn(bus, "emit")
        const race = raceBeforeReservation()
        const { id, collectionId } = await newCart(fitting())
        await authorize(collectionId)
        const run = await complete(id)
        race.mockRestore()
        expect(run.errors ?? []).toEqual([])
        const alerts = staffEvents(emit)
        expect(alerts).toHaveLength(1)
        expect(alerts[0].data).toEqual(expect.objectContaining({ kind: "order_pool_oversold", order_id: run.result.id }))
        expect(await orderNotes(run.result.id)).toHaveLength(1)
        emit.mockRestore()
      })
    })
  },
})
