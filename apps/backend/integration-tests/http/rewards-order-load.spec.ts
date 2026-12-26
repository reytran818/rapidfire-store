import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  beginOrderEditOrderWorkflow, beginReceiveReturnWorkflow, capturePaymentWorkflow, confirmOrderEditRequestWorkflow, confirmReturnReceiveWorkflow, createCustomersWorkflow,
  createOrderWorkflow, createRegionsWorkflow, createSalesChannelsWorkflow, createTaxRegionsWorkflow, dismissItemReturnRequestWorkflow, getOrderDetailWorkflow,
  orderEditUpdateItemQuantityWorkflow, receiveItemReturnRequestWorkflow,
} from "@medusajs/core-flows"
import { ContainerRegistrationKeys, Modules, remoteQueryObjectFromString } from "@medusajs/framework/utils"
import { loadRewardsOrder, orderMoney } from "../../src/lib/loyalty/order-load"
import { prepareAllocatedRefund } from "../../src/lib/loyalty/refund"
import { remainingReward } from "../../src/modules/loyalty/lib/earn"
import { allocationNote } from "../../src/modules/loyalty/lib/refund-allocation"
import { receivedUnits } from "../../src/modules/loyalty/lib/return-receipts"
import { allocatedRefundPaymentWorkflow } from "../../src/workflows/loyalty/refund-payment"

jest.setTimeout(180000)

// Rewards, affiliate commissions and refund checks all read the paid order through loadRewardsOrder. The unit tests use
// made-up orders, so only a real database shows what Medusa hands back for the fields asked for.
//   DB_USERNAME=... DB_TEMP_NAME=rf_itest_<lane>_http npm run test:integration:http -- rewards-order-load
medusaIntegrationTestRunner({
  dbName: process.env.DB_TEMP_NAME,
  testSuite: ({ getContainer }) => {
    describe("the order as rewards and commissions read it", () => {
      const placeOrder = async (quantity = 2) => {
        const container = getContainer()
        const { result: channels } = await createSalesChannelsWorkflow(container).run({ input: { salesChannelsData: [{ name: "Example channel" }] } })
        const { result: regions } = await createRegionsWorkflow(container).run({ input: { regions: [{ name: "Example region", currency_code: "usd", countries: ["us"] }] } })
        const { result: customers } = await createCustomersWorkflow(container).run({ input: { customersData: [{ email: "qa@example.com", has_account: true }] } })
        const { result: order } = await createOrderWorkflow(container).run({
          input: {
            region_id: regions[0].id, sales_channel_id: channels[0].id, customer_id: customers[0].id, email: "qa@example.com", currency_code: "usd", shipping_address: { country_code: "us" },
            items: [{ title: "Example product", quantity, unit_price: 30, is_tax_inclusive: true }, { title: "Second product", quantity: 1, unit_price: 45, is_tax_inclusive: true }],
            shipping_methods: [{ name: "Delivery", amount: 12.99, is_tax_inclusive: true }],
          } as any,
        })
        return order as any
      }
      // The order paid in full, and the refund of the staff Refund form.
      const paid = async (order_id: string, amount: number) => {
        const container = getContainer()
        const payments = container.resolve(Modules.PAYMENT) as any
        const collection = await payments.createPaymentCollections({ currency_code: "usd", amount })
        await container.resolve(ContainerRegistrationKeys.LINK).create({ [Modules.ORDER]: { order_id }, [Modules.PAYMENT]: { payment_collection_id: collection.id } })
        const session = await payments.createPaymentSession(collection.id, { provider_id: "pp_system_default", currency_code: "usd", amount, data: {} })
        const { id: payment_id } = await payments.authorizePaymentSession(session.id, {})
        await capturePaymentWorkflow(container).run({ input: { payment_id } })
        return {
          refund: (cents: { items?: number; shipping?: number; tax?: number }, return_links: Array<{ return_item_id: string; amount_cents: number }> = []) => {
            const { items = 0, shipping = 0, tax = 0 } = cents
            return allocatedRefundPaymentWorkflow(container).run({ input: { order_id, payment_id, amount: (items + shipping + tax) / 100, operation_key: randomUUID(),
              note: allocationNote({ items_cents: items, shipping_cents: shipping, tax_cents: tax, return_links }) } })
          },
          refunded: async () => Number((await payments.retrievePaymentCollection(collection.id)).refunded_amount),
        }
      }
      // An order that has been sent, with the helpers staff actions stand for.
      const sentOrder = async (quantity: number) => {
        const container = getContainer()
        const order = await placeOrder(quantity)
        const orders = container.resolve(Modules.ORDER) as any
        const line = order.items.find((item: any) => item.title === "Example product").id
        await orders.registerFulfillment({ order_id: order.id, items: [{ id: line, quantity }] })
        return {
          order, orders, line,
          open: async (units: number) => (await orders.createReturn({ order_id: order.id, items: [{ id: line, quantity: units }] })).id as string,
          receive: async (return_id: string, units: number, damaged = 0) => {
            await beginReceiveReturnWorkflow(container).run({ input: { return_id } })
            if (units) await receiveItemReturnRequestWorkflow(container).run({ input: { return_id, items: [{ id: line, quantity: units }] } })
            if (damaged) await dismissItemReturnRequestWorkflow(container).run({ input: { return_id, items: [{ id: line, quantity: damaged }] } })
            await confirmReturnReceiveWorkflow(container).run({ input: { return_id } })
          },
          read: async () => (await loadRewardsOrder(container, order.id))!,
          // The check every refund from the staff Refund form passes before money moves.
          refund: (cents: number, links: Array<{ return_item_id: string; amount_cents: number }>) => prepareAllocatedRefund(container, order.id, { payment_id: "pay_example", amount: cents / 100,
            note: allocationNote({ items_cents: cents, shipping_cents: 0, tax_cents: 0, return_links: links }) }),
        }
      }

      it("keeps the items with their quantities, so the total is the whole order", async () => {
        const order = await placeOrder()
        const read = await loadRewardsOrder(getContainer(), order.id)
        expect(read?.customer?.has_account).toBe(true)
        expect(read?.returns).toEqual([])
        expect(orderMoney(read!)).toMatchObject({ totalCents: 11799, itemSubtotalCents: 10500, shippingCents: 1299, returnedItemCents: 0 })
      })

      it("reads every return with its lines, and still the original item value", async () => {
        const { line, orders, open, receive, read } = await sentOrder(6)
        const canceled = await open(1)
        await orders.cancelReturn({ return_id: canceled })
        const received = await open(2)
        await receive(received, 2)
        const requested = await open(1)

        const order = await read()
        const rows = Object.fromEntries((order.returns ?? []).map((row) => [row.id, row]))
        expect(Object.keys(rows).sort()).toEqual([canceled, received, requested].sort())
        expect(rows[canceled].canceled_at).toBeTruthy()
        for (const [id, quantity, back] of [[canceled, 1, 0], [received, 2, 2], [requested, 1, 0]] as const) {
          expect(rows[id].items).toHaveLength(1)
          expect(rows[id].items?.[0].item_id).toBe(line)
          expect([Number(rows[id].items?.[0].quantity), Number(rows[id].items?.[0].received_quantity)]).toEqual([quantity, back])
        }
        expect(orderMoney(order)).toMatchObject({ itemSubtotalCents: 22500, returnedItemCents: 6000, allItemsReturned: false })
      })

      it("still lets staff refund when a second return asked for units that were already back", async () => {
        const { open, receive, read, refund } = await sentOrder(2)
        const first = await open(1)
        await receive(first, 1)
        const second = await open(2)
        await receive(second, 1)

        const order = await read()
        const lines = Object.fromEntries((order.returns ?? []).map((row) => [row.id, row.items![0].id]))
        expect(orderMoney(order).returnedItemCents).toBe(6000)
        await expect(refund(6000, [{ return_item_id: lines[first], amount_cents: 3000 }, { return_item_id: lines[second], amount_cents: 3000 }])).resolves.toMatchObject({ amount: 60 })
        await expect(refund(6000, [])).resolves.toMatchObject({ amount: 60 })
      })

      it("still lets staff refund when a whole parcel was received on one of two open returns", async () => {
        const { open, receive, read, refund } = await sentOrder(5)
        const first = await open(1)
        await open(3)
        await receive(first, 4)

        const order = await read()
        expect(orderMoney(order).returnedItemCents).toBe(12000)
        const link = { return_item_id: order.returns!.find((row) => row.id === first)!.items![0].id, amount_cents: 12000 }
        await expect(refund(12000, [link])).resolves.toMatchObject({ amount: 120 })
      })

      it("counts every round of every return, damaged units too, although the return lines keep only the last round", async () => {
        const { orders, open, receive, read } = await sentOrder(7)
        const [once, twice, waiting] = [await open(3), await open(3), await open(1)]
        await receive(once, 1)
        await receive(twice, 0, 1)
        await receive(twice, 1, 1)

        const [row] = await orders.listReturnItems({ return_id: twice })
        expect(Number(row.received_quantity)).toBe(2)
        const order = await read()
        expect(Object.fromEntries(order.returns!.map((entry) => [entry.id, Number(entry.items![0].received_quantity)]))).toEqual({ [once]: 1, [twice]: 3, [waiting]: 0 })
        expect(orderMoney(order).returnedItemCents).toBe(12000)
      })

      it("lets staff refund the rest when the units of a booked refund count on another return by now", async () => {
        const { order, open, receive, read } = await sentOrder(5)
        const { refund, refunded } = await paid(order.id, 207.99)
        const lost = async () => {
          const money = orderMoney(await read())
          return Math.round(19500 * remainingReward({ ...money, earnedCents: 0, itemValueCents: money.itemSubtotalCents, storeCreditCents: 0 }).refundedRatio)
        }

        // One parcel of four is received on the return of one and refunded there. The return of three stays open, and Medusa
        // neither cancels nor receives it before three more units are asked for.
        const [three, one] = [await open(3), await open(1)]
        await receive(one, 4)
        const line = (await read()).returns!.find((row) => row.id === one)!.items![0].id
        await refund({ items: 12000 }, [{ return_item_id: line, amount_cents: 12000 }])
        expect(await lost()).toBe(12000)
        await open(3)
        await receive(three, 3)
        expect(await lost()).toBe(15000)
        await refund({ shipping: 1299 })
        await refund({ items: 7500 })
        expect(await refunded()).toBe(207.99)
      })

      it("lets staff refund the rest when a line was refunded with its tax and then taken off the order", async () => {
        const container = getContainer()
        await createTaxRegionsWorkflow(container).run({ input: [{ country_code: "us", provider_id: "tp_system", default_tax_rate: { name: "Example tax", code: "example", rate: 10 } }] })
        const order = await placeOrder(1)
        const read = async () => orderMoney((await loadRewardsOrder(container, order.id))!)
        const before = await read()
        const { refund, refunded } = await paid(order.id, before.totalCents / 100)
        const [first, second] = [3000, 4500].map((cents) => ({ items: Math.round(cents / 1.1), tax: cents - Math.round(cents / 1.1) }))
        await refund(second)
        await beginOrderEditOrderWorkflow(container).run({ input: { order_id: order.id } })
        await orderEditUpdateItemQuantityWorkflow(container).run({ input: { order_id: order.id, items: [{ id: order.items.find((item: any) => item.title === "Second product").id, quantity: 0 }] } })
        await confirmOrderEditRequestWorkflow(container).run({ input: { order_id: order.id, confirmed_by: "user_example" } })

        // More tax is booked than the order has now, and the customer keeps the reward for the first line only.
        const after = await read()
        expect(after.taxCents).toBeLessThan(second.tax)
        expect(remainingReward({ ...after, earnedCents: 750, itemValueCents: before.itemSubtotalCents, storeCreditCents: 0 }).targetNetCents).toBe(300)
        await expect(refund(first)).rejects.toMatchObject({ code: "refund_not_started", message: expect.stringContaining("enter this tax under Items") })
        await refund({ items: before.totalCents - 4500 - before.shippingCents, shipping: before.shippingCents })
        expect(await refunded()).toBe(before.totalCents / 100)
      })

      it("fills in how much came back for the staff Refund form", async () => {
        const { order, open, receive } = await sentOrder(4)
        const id = await open(3)
        await receive(id, 1)
        await receive(id, 0, 1)

        // The exact two requests of the form, answered as Medusa's own routes answer them.
        const form = readFileSync(join(__dirname, "../../src/admin/widgets/order-refund-allocation.tsx"), "utf8")
        const fields = form.match(/\?fields=([^`]+)`/)![1].split(",")
        const { result } = await getOrderDetailWorkflow(getContainer()).run({ input: { order_id: order.id, fields } })
        const [line] = (result as any).returns[0].items
        expect([Number(line.quantity), Number(line.received_quantity), line.item.title]).toEqual([3, 1, "Example product"])
        const { fields: names, ...filters } = Object.fromEntries(new URLSearchParams(form.match(/\/changes\?([^`]+)`/)![1]))
        const read = getContainer().resolve(ContainerRegistrationKeys.REMOTE_QUERY) as any
        const rounds = await read(remoteQueryObjectFromString({ entryPoint: "order_change", variables: { filters: { ...filters, order_id: order.id } }, fields: names.split(",") }))
        expect(receivedUnits({ ...line, return_id: id }, rounds)).toBe(2)
      })
    })
  },
})
