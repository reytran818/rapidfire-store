import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  beginOrderEditOrderWorkflow, capturePaymentWorkflow, confirmOrderEditRequestWorkflow, createCustomersWorkflow, createOrderWorkflow,
  createRegionsWorkflow, createSalesChannelsWorkflow, orderEditUpdateItemQuantityWorkflow,
} from "@medusajs/core-flows"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { loadRewardsOrder, orderMoney } from "../../src/lib/loyalty/order-load"
import { observeOrder } from "../../src/lib/friend-rewards/order"

jest.setTimeout(180000)

// A friend reward is given only when the captured money covers what is owed, also after a REAL order edit
// (up and down) through Medusa's own workflows. The order here is made without a cart, so the cart that
// completed it (its frozen total) is put beside the order exactly as checkout leaves it.
//   DB_USERNAME=... DB_TEMP_NAME=rf_itest_<lane>_http npm run test:integration:http -- friend-reward-order-edit
medusaIntegrationTestRunner({
  dbName: process.env.DB_TEMP_NAME,
  testSuite: ({ getContainer }) => {
    describe("friend reward and order edits", () => {
      const setup = async () => {
        const container = getContainer()
        const { result: channels } = await createSalesChannelsWorkflow(container).run({ input: { salesChannelsData: [{ name: "Example channel" }] } })
        const { result: regions } = await createRegionsWorkflow(container).run({ input: { regions: [{ name: "Example region", currency_code: "usd", countries: ["us"] }] } })
        const { result: customers } = await createCustomersWorkflow(container).run({ input: { customersData: [{ email: "qa@example.com", has_account: true }] } })
        const { result: order } = await createOrderWorkflow(container).run({
          input: {
            region_id: regions[0].id, sales_channel_id: channels[0].id, customer_id: customers[0].id, email: "qa@example.com", currency_code: "usd", shipping_address: { country_code: "us" },
            items: [{ title: "Example product", quantity: 1, unit_price: 30, is_tax_inclusive: true }, { title: "Second product", quantity: 1, unit_price: 45, is_tax_inclusive: true }],
            shipping_methods: [{ name: "Delivery", amount: 12.99, is_tax_inclusive: true }],
          } as any,
        })
        const total = 87.99
        const payments = container.resolve(Modules.PAYMENT) as any
        const collection = await payments.createPaymentCollections({ currency_code: "usd", amount: total })
        await container.resolve(ContainerRegistrationKeys.LINK).create({ [Modules.ORDER]: { order_id: (order as any).id }, [Modules.PAYMENT]: { payment_collection_id: collection.id } })
        const session = await payments.createPaymentSession(collection.id, { provider_id: "pp_system_default", currency_code: "usd", amount: total, data: {} })
        const { id: payment_id } = await payments.authorizePaymentSession(session.id, {})
        await capturePaymentWorkflow(container).run({ input: { payment_id } })
        const id = (order as any).id as string
        const second = (order as any).items.find((item: any) => item.title === "Second product").id
        const paidAt = async () => {
          const read = (await loadRewardsOrder(container, id))!
          const placed = { ...read, cart: { id: "cart_example", completed_at: new Date(), customer_id: customers[0].id, total } }
          return { read, paidAt: observeOrder(placed as any, customers[0].id, false, null).paidAt, money: orderMoney(placed as any) }
        }
        const edit = async (quantity: number) => {
          await beginOrderEditOrderWorkflow(container).run({ input: { order_id: id } })
          await orderEditUpdateItemQuantityWorkflow(container).run({ input: { order_id: id, items: [{ id: second, quantity }] } })
          await confirmOrderEditRequestWorkflow(container).run({ input: { order_id: id, confirmed_by: "user_example" } })
        }
        return { paidAt, edit }
      }

      it("pays the reward on the original total, waits after an edit up, and still pays after an edit down", async () => {
        const { paidAt, edit } = await setup()
        expect((await paidAt()).paidAt).not.toBeNull()
        await edit(3)
        const up = await paidAt()
        expect(Number(up.read.total)).toBeGreaterThan(87.99)
        expect(up.paidAt).toBeNull()
      })

      it("keeps the original cart total owed after an edit down", async () => {
        const { paidAt, edit } = await setup()
        await edit(0)
        const down = await paidAt()
        expect(Number(down.read.total)).toBeLessThan(87.99)
        // Ordinary cash back and commission read the order's own (smaller) total, as on main.
        expect(down.money.totalCents).toBe(Math.round(Number(down.read.total) * 100))
        expect(down.paidAt).not.toBeNull()
      })
    })
  },
})
