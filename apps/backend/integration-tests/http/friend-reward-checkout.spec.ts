import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  addShippingMethodToCartWorkflow,
  beginOrderEditOrderWorkflow,
  capturePaymentWorkflow,
  completeCartWorkflow,
  confirmOrderEditRequestWorkflow,
  createApiKeysWorkflow,
  createCartWorkflow,
  createInventoryItemsWorkflow,
  createPaymentCollectionForCartWorkflow,
  createPaymentSessionsWorkflow,
  createProductsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  createShippingOptionsWorkflow,
  createShippingProfilesWorkflow,
  createStockLocationsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  orderEditUpdateItemQuantityWorkflow,
  refundPaymentWorkflow,
  updateCartWorkflow,
} from "@medusajs/core-flows"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createAgeVerification } from "../../src/lib/age-verification"
import { reconcileFriendOrder } from "../../src/lib/friend-rewards/reconcile"
import { ensureAccount, loyaltyService } from "../../src/lib/loyalty/service"
import { applyStoreCredit } from "../../src/lib/loyalty/cart-credit"
import { friendOwedCents, loadRewardsOrder } from "../../src/lib/loyalty/order-load"
import { save } from "../../src/modules/loyalty/lib/friends"

jest.setTimeout(300000)

// Friend rewards through the REAL order-to-cart link: a friend link, a real sign-up, a real cart completed by
// completeCartWorkflow with the test payment (its validate hooks run), a capture, and the settlement. The programmes are
// switched on only inside these tests, in the disposable database the runner creates. Run:
//   DB_TEMP_NAME=rf_itest_<lane>_http npm run test:integration:http -- friend-reward-checkout
process.env.ALLOW_TEST_PAYMENT_PROVIDER = "true"
const SECRET = process.env.AGE_VERIFICATION_SECRET ?? "friend-checkout-test-secret"
process.env.AGE_VERIFICATION_SECRET = SECRET
const PASSWORD = "Throwaway-pass-1"

const TERMS = { enabled: true, sender: 1000, friend: 500, minimum: 5000, hold: 0, monthly: 10, lifetime: 50, window: 30 }

medusaIntegrationTestRunner({
  dbName: process.env.DB_TEMP_NAME,
  testSuite: ({ getContainer, api }) => {
    describe("friend rewards on a real checkout", () => {
      let shared: { publishableKey: string; shippingOptionId: string; channelId: string; regionId: string; variantId: string }
      let counter = 0

      const loyalty = () => loyaltyService(getContainer())
      const sql = <T = any>(text: string, params: unknown[] = []) => loyalty().friendTransaction(db => db.execute(text, params)) as Promise<T[]>
      const headers = (token?: string) => ({ "x-publishable-api-key": shared.publishableKey, ...(token ? { authorization: `Bearer ${token}` } : {}) })

      const programmes = async (on: boolean, terms: Partial<typeof TERMS> = {}) => {
        await loyalty().saveSettings({ program_enabled: on, max_redeem_percent: on ? 100 : 0, hold_days: 0, min_redeem_order_cents: 5000, min_cash_due_cents: 100 })
        await loyalty().friendTransaction(db => save(db, { ...TERMS, ...terms, enabled: on }))
      }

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
          name: "Example delivery", type: "shipping",
          service_zones: [{ name: "Example zone", geo_zones: [{ country_code: "us", type: "country" }] }],
        })
        const link = container.resolve(ContainerRegistrationKeys.LINK) as any
        await link.create([
          { [Modules.STOCK_LOCATION]: { stock_location_id: locations[0].id }, [Modules.FULFILLMENT]: { fulfillment_set_id: set.id } },
          { [Modules.STOCK_LOCATION]: { stock_location_id: locations[0].id }, [Modules.FULFILLMENT]: { fulfillment_provider_id: "manual_manual" } },
        ])
        const { result: options } = await createShippingOptionsWorkflow(container).run({
          input: [{
            name: "Standard Shipping", price_type: "flat", provider_id: "manual_manual", service_zone_id: set.service_zones[0].id,
            shipping_profile_id: profiles[0].id, type: { label: "Standard", description: "Standard", code: "standard" },
            prices: [{ currency_code: "usd", amount: 10 }],
            rules: [{ attribute: "enabled_in_store", value: "true", operator: "eq" }, { attribute: "is_return", value: "false", operator: "eq" }],
          }],
        })
        const { result: items } = await createInventoryItemsWorkflow(container).run({
          input: { items: [{ sku: "example-flower", location_levels: [{ location_id: locations[0].id, stocked_quantity: 500 }] }] },
        })
        const { result: products } = await createProductsWorkflow(container).run({
          input: {
            products: [{
              title: "Example Flower", status: "published" as any, shipping_profile_id: profiles[0].id,
              options: [{ title: "Size", values: ["1/8"] }], sales_channels: [{ id: channels[0].id }],
              variants: [{ title: "1/8", sku: "ex-eighth", options: { Size: "1/8" }, manage_inventory: true, inventory_items: [{ inventory_item_id: items[0].id, required_quantity: 1 }], prices: [{ amount: 60, currency_code: "usd" }] }],
            }],
          },
        })
        const { result: keys } = await createApiKeysWorkflow(container).run({ input: { api_keys: [{ title: "Example", type: "publishable", created_by: "" }] } })
        await linkSalesChannelsToApiKeyWorkflow(container).run({ input: { id: keys[0].id, add: [channels[0].id] } })
        shared = { publishableKey: keys[0].token, shippingOptionId: options[0].id, channelId: channels[0].id, regionId: regions[0].id, variantId: products[0].variants[0].id }
      })

      // A real account through the store routes: register, create the customer, sign in again for a token with the actor.
      const signUp = async (name: string) => {
        const email = `${name}-${++counter}@example.com`
        const registered = await api.post("/auth/customer/emailpass/register", { email, password: PASSWORD })
        const created = await api.post("/store/customers", { email }, { headers: headers(registered.data.token) })
        expect(created.status).toBe(200)
        const login = await api.post("/auth/customer/emailpass", { email, password: PASSWORD })
        return { id: created.data.customer.id as string, email, token: login.data.token as string }
      }

      // Sender signs up and reads the code, the friend follows the link (real visit route), signs up and binds the receipt.
      const invitedPair = async () => {
        const sender = await signUp("sender")
        const mine = await api.get("/store/customers/me/friends", { headers: headers(sender.token) })
        expect(mine.status).toBe(200)
        const code = mine.data.account.code as string
        const visit = await api.post("/store/friend-visit", { code }, { headers: headers() })
        expect(visit.data.ticket).toMatch(/^[0-9a-f]{64}$/)
        const friend = await signUp("friend")
        const bound = await api.post("/store/customers/me/friends", { ticket: visit.data.ticket }, { headers: headers(friend.token) })
        expect(bound.status).toBe(200)
        const friendAccount = await ensureAccount(getContainer(), friend.id)
        const [claim] = await sql("select id, state from friend_reward where friend_id = ?", [friendAccount.id])
        return { sender, friend, friendAccount, claim: claim as { id: string; state: string } | undefined }
      }

      const newCart = async (customerId: string, email: string, quantity: number, credit?: { cents: number }) => {
        const container = getContainer()
        const { result: cart } = await createCartWorkflow(container).run({
          input: { region_id: shared.regionId, sales_channel_id: shared.channelId, currency_code: "usd", customer_id: customerId, email, items: [{ variant_id: shared.variantId, quantity }] },
        })
        await updateCartWorkflow(container).run({ input: { id: cart.id, metadata: { age_verification: createAgeVerification(cart.id, new Date(), SECRET) } } })
        await addShippingMethodToCartWorkflow(container).run({ input: { cart_id: cart.id, options: [{ id: shared.shippingOptionId }] } })
        if (credit) await applyStoreCredit(container, { cartId: cart.id, customerId, requestedCents: credit.cents })
        await createPaymentCollectionForCartWorkflow(container).run({ input: { cart_id: cart.id } })
        const query = container.resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({ entity: "cart", fields: ["id", "total", "payment_collection.id"], filters: { id: cart.id } })
        const collectionId = (data[0] as any).payment_collection.id as string
        await createPaymentSessionsWorkflow(container).run({ input: { payment_collection_id: collectionId, provider_id: "pp_system_default" } })
        return { id: cart.id, total: Number((data[0] as any).total) }
      }

      // The real completion route, as the signed-in friend.
      const checkout = async (cartId: string, token: string) => {
        const response = await api.post(`/store/carts/${cartId}/complete`, {}, { headers: headers(token), validateStatus: () => true })
        expect(response.data.type).toBe("order")
        return response.data.order.id as string
      }

      const paymentsOf = async (orderId: string) => {
        const query = getContainer().resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({ entity: "order", fields: ["id", "total", "items.id", "payment_collections.payments.id", "payment_collections.payments.amount"], filters: { id: orderId } })
        const order = data[0] as any
        const payments = order.payment_collections.flatMap((c: any) => c.payments) as Array<{ id: string; amount: unknown }>
        return { total: Number(order.total), payments, items: order.items as Array<{ id: string }> }
      }

      const capture = async (orderId: string) => {
        const { payments } = await paymentsOf(orderId)
        for (const payment of payments) await capturePaymentWorkflow(getContainer()).run({ input: { payment_id: payment.id } })
      }

      const claimOf = async (id: string) => (await sql("select state, reason from friend_reward where id = ?", [id]))[0] as { state: string; reason: string | null }
      const movements = (claimId: string) => sql<{ reason: string; delta_credit_cents: number; account_id: string }>(
        "select reason, delta_credit_cents, account_id from loyalty_ledger_entry where idempotency_key like ? order by created_at", [`friend:${claimId}:%`])
      const settle = (orderId: string) => reconcileFriendOrder(getContainer(), orderId)

      it("credits both sides once after a real checkout, takes both back on a full refund, and ignores repeated and simultaneous events", async () => {
        await programmes(true)
        const { sender, friend, claim } = await invitedPair()
        expect(claim?.state).toBe("joined")

        const cart = await newCart(friend.id, friend.email, 1)
        const orderId = await checkout(cart.id, friend.token)

        // The REAL order-to-cart link carries the total frozen at checkout.
        const read = (await loadRewardsOrder(getContainer(), orderId))!
        expect(read.cart?.id).toBe(cart.id)
        expect(Number(read.cart?.total)).toBeCloseTo(cart.total, 2)
        expect(friendOwedCents(read)).toBe(Math.round(cart.total * 100))

        await settle(orderId)
        expect((await claimOf(claim!.id)).state).toBe("ordered")
        expect(await movements(claim!.id)).toEqual([])

        await capture(orderId)
        await settle(orderId)
        expect((await claimOf(claim!.id)).state).toBe("earned")
        const after = await movements(claim!.id)
        expect(after.map(m => [m.reason, m.delta_credit_cents]).sort()).toEqual([["friend_earned", 1000], ["friend_earned", 500]].sort())

        // A repeated event and three at once change nothing.
        await settle(orderId)
        await Promise.all([settle(orderId), settle(orderId), settle(orderId)])
        expect(await movements(claim!.id)).toHaveLength(2)

        // A full cash refund takes both back, once.
        const { payments, total } = await paymentsOf(orderId)
        await refundPaymentWorkflow(getContainer()).run({ input: { payment_id: payments[0].id, amount: total } })
        await settle(orderId)
        await Promise.all([settle(orderId), settle(orderId)])
        expect((await claimOf(claim!.id)).state).toBe("reversed")
        const moved = await movements(claim!.id)
        expect(moved).toHaveLength(4)
        const net = new Map<string, number>()
        for (const m of moved) net.set(m.account_id, (net.get(m.account_id) ?? 0) + Number(m.delta_credit_cents))
        expect([...net.values()]).toEqual([0, 0])
        expect(sender.id).toBeTruthy()
      })

      it("credits once when the first settlements run at the same time, and waits for the hold", async () => {
        await programmes(true, { hold: 1 })
        const { friend, claim } = await invitedPair()
        const cart = await newCart(friend.id, friend.email, 1)
        const orderId = await checkout(cart.id, friend.token)
        await capture(orderId)
        await settle(orderId)
        expect((await claimOf(claim!.id)).state).toBe("pending")
        expect(await movements(claim!.id)).toEqual([])
        // The hold passes (the claim keeps the terms it was joined with).
        await sql("update friend_reward set terms = jsonb_set(terms, '{hold}', '0') where id = ?", [claim!.id])
        await Promise.all([settle(orderId), settle(orderId), settle(orderId)])
        expect((await claimOf(claim!.id)).state).toBe("earned")
        expect(await movements(claim!.id)).toHaveLength(2)
      })

      it("pays on a cart that used store credit", async () => {
        await programmes(true)
        const { friend, friendAccount, claim } = await invitedPair()
        await loyalty().adjust({ account_id: friendAccount.id, delta_credit_cents: 3000, reason: "admin_adjustment", idempotency_key: `test-credit:${friend.id}` })
        const cart = await newCart(friend.id, friend.email, 2, { cents: 2000 })
        const orderId = await checkout(cart.id, friend.token)
        const read = (await loadRewardsOrder(getContainer(), orderId))!
        // 2 x 60 + 10 shipping = 130, less 20 of credit: 110 is what was due and what is captured.
        expect(cart.total).toBeCloseTo(110, 2)
        expect(friendOwedCents(read)).toBe(11000)
        await capture(orderId)
        await settle(orderId)
        expect((await claimOf(claim!.id)).state).toBe("earned")
        expect(await movements(claim!.id)).toHaveLength(2)
      })

      it("waits when the order is edited upwards, and pays once the rest is paid", async () => {
        await programmes(true, { hold: 1 })
        const { friend, claim } = await invitedPair()
        const cart = await newCart(friend.id, friend.email, 1)
        const orderId = await checkout(cart.id, friend.token)
        await capture(orderId)
        await settle(orderId)
        expect((await claimOf(claim!.id)).state).toBe("pending")

        const container = getContainer()
        const { items } = await paymentsOf(orderId)
        await beginOrderEditOrderWorkflow(container).run({ input: { order_id: orderId } })
        await orderEditUpdateItemQuantityWorkflow(container).run({ input: { order_id: orderId, items: [{ id: items[0].id, quantity: 3 }] } })
        await confirmOrderEditRequestWorkflow(container).run({ input: { order_id: orderId, confirmed_by: "user_example" } })
        const { total } = await paymentsOf(orderId)
        expect(total).toBeGreaterThan(cart.total)

        // Hold passed, but the captured money no longer covers what is owed: it waits, nothing is credited.
        await sql("update friend_reward set terms = jsonb_set(terms, '{hold}', '0') where id = ?", [claim!.id])
        await settle(orderId)
        expect((await claimOf(claim!.id)).state).toBe("ordered")
        expect(await movements(claim!.id)).toEqual([])

        // The rest is paid.
        const payments = container.resolve(Modules.PAYMENT) as any
        const collection = await payments.createPaymentCollections({ currency_code: "usd", amount: total - cart.total })
        await container.resolve(ContainerRegistrationKeys.LINK).create({ [Modules.ORDER]: { order_id: orderId }, [Modules.PAYMENT]: { payment_collection_id: collection.id } })
        const session = await payments.createPaymentSession(collection.id, { provider_id: "pp_system_default", currency_code: "usd", amount: total - cart.total, data: {} })
        const { id: paymentId } = await payments.authorizePaymentSession(session.id, {})
        await capturePaymentWorkflow(container).run({ input: { payment_id: paymentId } })
        await settle(orderId)
        expect((await claimOf(claim!.id)).state).toBe("earned")
        expect(await movements(claim!.id)).toHaveLength(2)
      })

      it("keeps an EARNED reward through an order edit upwards, then takes it back once on a real full refund", async () => {
        await programmes(true)
        const { friend, claim } = await invitedPair()
        const cart = await newCart(friend.id, friend.email, 1)
        const orderId = await checkout(cart.id, friend.token)
        await capture(orderId)
        await settle(orderId)
        expect((await claimOf(claim!.id)).state).toBe("earned")
        expect(await movements(claim!.id)).toHaveLength(2)

        // Edit upwards after the reward was earned: the order now owes more than was captured.
        const container = getContainer()
        const { items } = await paymentsOf(orderId)
        await beginOrderEditOrderWorkflow(container).run({ input: { order_id: orderId } })
        await orderEditUpdateItemQuantityWorkflow(container).run({ input: { order_id: orderId, items: [{ id: items[0].id, quantity: 3 }] } })
        await confirmOrderEditRequestWorkflow(container).run({ input: { order_id: orderId, confirmed_by: "user_example" } })
        const edited = await paymentsOf(orderId)
        expect(edited.total).toBeGreaterThan(cart.total)
        await settle(orderId)
        await Promise.all([settle(orderId), settle(orderId)])
        expect((await claimOf(claim!.id)).state).toBe("earned")
        expect(await movements(claim!.id)).toHaveLength(2)

        // A real full refund of the captured money takes both sides back, once.
        await refundPaymentWorkflow(container).run({ input: { payment_id: edited.payments[0].id, amount: cart.total } })
        await settle(orderId)
        await Promise.all([settle(orderId), settle(orderId)])
        expect((await claimOf(claim!.id)).state).toBe("reversed")
        const moved = await movements(claim!.id)
        expect(moved).toHaveLength(4)
        const net = new Map<string, number>()
        for (const m of moved) net.set(m.account_id, (net.get(m.account_id) ?? 0) + Number(m.delta_credit_cents))
        expect([...net.values()]).toEqual([0, 0])
      })

      it("does nothing with the programme off", async () => {
        await programmes(true)
        const { friend, claim, sender } = await invitedPair()
        const cart = await newCart(friend.id, friend.email, 1)
        const orderId = await checkout(cart.id, friend.token)
        await capture(orderId)
        await programmes(false)
        await settle(orderId)
        expect((await claimOf(claim!.id)).state).toBe("refused")
        expect(await movements(claim!.id)).toEqual([])

        // A new link visit offers and binds nothing while it is off.
        const code = (await sql("select code from friend_code limit 1"))[0]?.code as string
        const visit = await api.post("/store/friend-visit", { code }, { headers: headers() })
        expect(visit.data).toEqual({ offer: null })
        expect(sender.id).toBeTruthy()
      })
    })
  },
})
