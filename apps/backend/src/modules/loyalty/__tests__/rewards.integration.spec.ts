import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { LOYALTY_MODULE } from ".."
import LoyaltyModuleService from "../service"
import LoyaltyAccount from "../models/loyalty-account"
import LoyaltyLedgerEntry from "../models/loyalty-ledger-entry"
import LoyaltyEarning from "../models/loyalty-earning"
import LoyaltyHold from "../models/loyalty-hold"
import LoyaltySetting from "../models/loyalty-setting"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { reconcileOrderRewards } from "../../../lib/loyalty/earning"
import { earnCents } from "../lib/earn"
import { prepareAllocatedRefund } from "../../../lib/loyalty/refund"
import { allocationNote } from "../lib/refund-allocation"
import { fakeReturns, makeOrder } from "../../../lib/loyalty/__tests__/fakes"

jest.setTimeout(60000)

// Real Postgres, using an isolated schema in the existing DB_TEMP_NAME database: ledger progress, reservations and the
// debit at placement under concurrency. Run with
//   DB_USERNAME=$(whoami) npm run test:integration:modules -- loyalty/__tests__/rewards.integration
moduleIntegrationTestRunner<LoyaltyModuleService>({
  dbName: process.env.DB_TEMP_NAME,
  schema: "loyalty_rewards_test",
  moduleName: LOYALTY_MODULE,
  moduleModels: [LoyaltyAccount, LoyaltyLedgerEntry, LoyaltyEarning, LoyaltyHold, LoyaltySetting],
  resolve: "./src/modules/loyalty",
  testSuite: ({ service, medusaApp, MikroOrmWrapper }) => {
    const fund = async (customer: string, cents: number) => {
      const { account } = await service.getOrCreate({ customer_id: customer })
      if (cents) {
        await service.adjust({ account_id: account.id, delta_credit_cents: cents, reason: "seed" })
      }
      return account.id
    }
    const ledgerSum = async (accountId: string) => {
      const entries = await service.listLoyaltyLedgerEntries({ account_id: accountId }, { take: null })
      return entries.reduce((sum, e) => sum + e.delta_credit_cents, 0)
    }

    describe("money review regressions", () => {
      it("keeps generated targets and real ledger sums identical under event permutations", async () => {
        let seed = 7193
        const integer = (max: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % (max + 1) }
        for (let sample = 0; sample < 40; sample++) {
          const itemValue = 10000 + integer(30000)
          const credit = integer(itemValue - 100)
          const returned = 1 + integer(Math.floor(itemValue / 4))
          const overlap = integer(returned)
          const independent = integer(Math.floor(itemValue / 3))
          const shipping = 1 + integer(2500)
          const tax = integer(5000)
          const state = ["pending", "available", "spent"][sample % 3]
          await service.saveSettings({ program_enabled: true, earn_tiers: [{ from_cents: 0, rate_percent: 2 }], hold_days: state === "pending" ? 7 : 0 })
          const earned = earnCents(itemValue - credit, 2)
          const refundedCash = overlap + independent
          const fullyRefunded = refundedCash >= itemValue + shipping + tax - credit
          const numerator = BigInt(earned) * BigInt(itemValue - returned - independent)
          const divisor = BigInt(itemValue)
          const expected = fullyRefunded ? 0 : Number(numerator / divisor + (numerator % divisor * 2n >= divisor ? 1n : 0n))
          for (const reversed of [false, true]) {
            const now = new Date()
            const suffix = `${sample}_${reversed}`
            const order = makeOrder({ id: `order_property_${suffix}`, customer_id: `cus_property_${suffix}`, items: itemValue / 100, credit: credit / 100, shipping: shipping / 100, capturedAt: now.toISOString() })
            order.tax_total = tax / 100
            order.total = (itemValue + shipping + tax - credit) / 100
            order.payment_collections[0].captured_amount = order.total
            order.items = [{ id: "item_property", unit_price: 0.01, detail: { quantity: itemValue, return_received_quantity: 0 } }]
            order.returns = [{ id: "return_property", items: [{ id: "line_property", item_id: "item_property", quantity: returned, received_quantity: 0 }] }]
            const refunds: any[] = []
            order.payment_collections[0].payments[0].refunds = refunds
            const scope = { resolve: (key: string) => {
              if (key === LOYALTY_MODULE) return service
              if (key === ContainerRegistrationKeys.QUERY) return { graph: async ({ entity }: { entity: string }) => ({ data: entity === "order" ? [order] : [] }) }
              if (key === Modules.ORDER) return fakeReturns({ [order.id]: order })
              if (key === ContainerRegistrationKeys.LOGGER) return { info() {}, warn() {}, error() {} }
              throw new Error(`Missing test dependency: ${key}`)
            } }
            const run = (at = now) => reconcileOrderRewards(scope as never, order.id, at)
            await run()
            const [account] = await service.listLoyaltyAccounts({ customer_id: order.customer_id })
            if (state === "spent") await service.adjust({ account_id: account.id, delta_credit_cents: -earned, reason: "redeemed" })
            const actions = [
              () => { order.items[0].detail.return_received_quantity = returned; order.returns[0].items[0].received_quantity = returned },
              () => { refunds.push({ id: "linked", amount: overlap / 100, metadata: { rewards_allocation: { items_cents: overlap, shipping_cents: 0, tax_cents: 0, return_links: overlap ? [{ return_item_id: "line_property", amount_cents: overlap }] : [] } } }) },
              () => { refunds.push({ id: "independent", amount: independent / 100, metadata: { rewards_allocation: { items_cents: independent, shipping_cents: 0, tax_cents: 0, return_links: [] } } }) },
            ]
            for (const action of reversed ? [...actions].reverse() : actions) {
              action()
              order.payment_collections[0].refunded_amount = refunds.reduce((sum, row) => sum + Math.round(row.amount * 100), 0) / 100
              await run()
              const [progress] = await service.listLoyaltyEarnings({ order_id: order.id })
              expect(progress.target_cents).toBeGreaterThanOrEqual(0)
              expect(progress.target_cents).toBeLessThanOrEqual(earned)
            }
            await run(new Date(now.getTime() + 8 * 86_400_000))
            const [progress] = await service.listLoyaltyEarnings({ order_id: order.id })
            expect(progress.target_cents).toBe(expected)
            const entries = await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })
            expect(entries.filter((entry) => entry.idempotency_key?.startsWith(`earn:${order.id}:`)).reduce((sum, entry) => sum + entry.delta_credit_cents - entry.delta_clawback_cents, 0)).toBe(expected)
            const balance = await service.retrieveLoyaltyAccount(account.id)
            expect(balance).toMatchObject({ store_credit_cents: state === "spent" ? 0 : expected, clawback_cents: state === "spent" ? earned - expected : 0 })
            await run(new Date(now.getTime() + 8 * 86_400_000))
            expect(await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })).toEqual(entries)
          }
        }
      }, 180000)

      it.each(["pending", "available", "spent"].flatMap((state) => [0, 40].flatMap((credit) => [0, 1000, 2500].map((overlap) => [state, credit, overlap] as const))))("reconciles independent and overlapping losses in the real ledger: %s, credit %i, overlap %i", async (state, credit, overlap) => {
        await service.saveSettings({ program_enabled: true, hold_days: state === "pending" ? 7 : 0 })
        const now = new Date()
        const order = makeOrder({ id: "order_independent", customer_id: "cus_independent", items: 100, credit, shipping: 12.99, capturedAt: now.toISOString() })
        order.tax_total = 10
        order.total = 122.99 - credit
        order.payment_collections[0].captured_amount = order.total
        order.items = [{ id: "item_a", unit_price: 25, is_tax_inclusive: false, tax_lines: [{ rate: 10 }], adjustments: [], detail: { quantity: 4, return_received_quantity: 0 } }]
        order.returns = [{ id: "return_1", items: [{ id: "return_a", item_id: "item_a", quantity: 1, received_quantity: 0 }] }]
        const scope = { resolve: (key: string) => {
          if (key === LOYALTY_MODULE) return service
          if (key === ContainerRegistrationKeys.QUERY) return { graph: async ({ entity }: { entity: string }) => ({ data: entity === "order" ? [order] : [] }) }
          if (key === Modules.ORDER) return fakeReturns({ [order.id]: order })
          if (key === ContainerRegistrationKeys.LOGGER) return { info() {}, warn() {}, error() {} }
          throw new Error(`Missing test dependency: ${key}`)
        } }
        const run = (at = now) => reconcileOrderRewards(scope as never, order.id, at)
        await run()
        const [account] = await service.listLoyaltyAccounts({ customer_id: order.customer_id })
        const [earning] = await service.listLoyaltyEarnings({ order_id: order.id })
        const earned = credit ? 120 : 200
        expect(earning.earned_cents).toBe(earned)
        if (state === "spent") await service.adjust({ account_id: account.id, delta_credit_cents: -earned, reason: "redeemed" })
        order.items[0].detail.return_received_quantity = 1
        order.returns[0].items[0].received_quantity = 1
        await run()
        order.payment_collections[0].refunded_amount = 25
        order.payment_collections[0].payments[0].refunds = [{ id: "refund_b", amount: 25, metadata: { rewards_allocation: {
          items_cents: 2500, shipping_cents: 0, tax_cents: 0,
          return_links: overlap ? [{ return_item_id: "return_a", amount_cents: overlap }] : [],
        } } }]
        await run()
        const expected = Math.round(earned * (5000 + overlap) / 10000)
        expect(await service.retrieveLoyaltyEarning(earning.id)).toMatchObject({ target_cents: expected })
        await run(new Date(now.getTime() + 8 * 86_400_000))
        const before = await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })
        await run(new Date(now.getTime() + 8 * 86_400_000))
        expect(await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })).toEqual(before)
        expect(await service.retrieveLoyaltyAccount(account.id)).toMatchObject({ store_credit_cents: state === "spent" ? 0 : expected, clawback_cents: state === "spent" ? earned - expected : 0 })
        const entries = before.filter((entry) => entry.idempotency_key?.startsWith(`earn:${order.id}:`))
        expect(entries.reduce((sum, entry) => sum + entry.delta_credit_cents - entry.delta_clawback_cents, 0)).toBe(expected)
        if (state === "available" && overlap === 0) expect(entries.map((entry) => entry.delta_credit_cents).sort((a, b) => a - b)).toEqual([-earned / 4, -earned / 4, earned])
      })

      it.each(["pending", "available", "spent"])("combines disjoint 25-cent losses in the real ledger while %s", async (state) => {
        await service.saveSettings({ program_enabled: true, hold_days: state === "pending" ? 7 : 0 })
        const now = new Date()
        const order = makeOrder({ id: "order_small_loss", customer_id: "cus_small_loss", items: 100, credit: 40, shipping: 12.99, capturedAt: now.toISOString() })
        order.items = [{ id: "item_small", unit_price: 0.25, detail: { quantity: 400, return_received_quantity: 0 } }]
        order.returns = [{ id: "small_return", items: [{ id: "small_line", item_id: "item_small", quantity: 1, received_quantity: 0 }] }]
        const scope = { resolve: (key: string) => {
          if (key === LOYALTY_MODULE) return service
          if (key === ContainerRegistrationKeys.QUERY) return { graph: async ({ entity }: { entity: string }) => ({ data: entity === "order" ? [order] : [] }) }
          if (key === Modules.ORDER) return fakeReturns({ [order.id]: order })
          if (key === ContainerRegistrationKeys.LOGGER) return { info() {}, warn() {}, error() {} }
          throw new Error(`Missing test dependency: ${key}`)
        } }
        const run = (at = now) => reconcileOrderRewards(scope as never, order.id, at)
        await run()
        const [account] = await service.listLoyaltyAccounts({ customer_id: order.customer_id })
        if (state === "spent") await service.adjust({ account_id: account.id, delta_credit_cents: -120, reason: "redeemed" })
        order.items[0].detail.return_received_quantity = 1
        order.returns[0].items[0].received_quantity = 1
        await run()
        order.payment_collections[0].refunded_amount = 0.25
        order.payment_collections[0].payments[0].refunds = [{ id: "small_refund", amount: 0.25, metadata: { rewards_allocation: { items_cents: 25, shipping_cents: 0, tax_cents: 0, return_links: [] } } }]
        await run()
        await run(new Date(now.getTime() + 8 * 86_400_000))
        const [earning] = await service.listLoyaltyEarnings({ order_id: order.id })
        expect(earning.target_cents).toBe(119)
        expect(await service.retrieveLoyaltyAccount(account.id)).toMatchObject({ store_credit_cents: state === "spent" ? 0 : 119, clawback_cents: state === "spent" ? 1 : 0 })
        const entries = await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })
        expect(entries.filter((entry) => entry.idempotency_key?.startsWith(`earn:${order.id}:`)).reduce((sum, entry) => sum + entry.delta_credit_cents - entry.delta_clawback_cents, 0)).toBe(119)
      })

      it.each(["available", "spent", "pending"].flatMap((state) => [true, false].map((recorded) => [state, recorded] as const)))("balances allocated refund sequences in the real ledger while %s, recorded returns: %s", async (state, recorded) => {
        await service.saveSettings({ program_enabled: true, hold_days: state === "pending" ? 7 : 0 })
        const now = new Date()
        const order = makeOrder({ id: "order_allocated", customer_id: "cus_allocated", items: 100, credit: 40, shipping: 12.99, capturedAt: now.toISOString() })
        order.tax_total = 10
        order.total = 82.99
        order.payment_collections[0].captured_amount = 82.99
        const refunds: any[] = []
        order.payment_collections[0].payments[0].refunds = refunds
        const scope = { resolve: (key: string) => {
          if (key === LOYALTY_MODULE) return service
          if (key === ContainerRegistrationKeys.QUERY) return { graph: async ({ entity }: { entity: string }) => ({ data: entity === "order" ? [order] : [] }) }
          if (key === Modules.ORDER) return fakeReturns({ [order.id]: order })
          if (key === ContainerRegistrationKeys.LOGGER) return { info() {}, warn() {}, error() {} }
          throw new Error(`Missing test dependency: ${key}`)
        } }
        const run = () => reconcileOrderRewards(scope as never, order.id, now)
        await run()
        const [account] = await service.listLoyaltyAccounts({ customer_id: "cus_allocated" })
        const [earning] = await service.listLoyaltyEarnings({ order_id: order.id })
        if (state === "spent") await service.adjust({ account_id: account.id, delta_credit_cents: -120, reason: "redeemed" })
        for (const [index, [items, shipping, tax, returned, target]] of [
          [2500, 0, 0, 2500, 90], [2500, 0, 0, 2500, 60],
          [0, 1299, 1000, 5000, 60], [1000, 0, 0, 5000, 0],
        ].entries()) {
          refunds.push({ id: `refund_${index}`, amount: (items + shipping + tax) / 100,
            metadata: { rewards_allocation: { items_cents: items, shipping_cents: shipping, tax_cents: tax, return_links: recorded && index < 2 ? [{ return_item_id: `return_line_${index}`, amount_cents: items }] : [] } } })
          order.payment_collections[0].refunded_amount = refunds.reduce((sum, refund) => sum + Math.round(refund.amount * 100), 0) / 100
          order.item_subtotal = recorded ? 100 - returned / 100 : 100
          order.items = [{ id: "item_fixture", unit_price: 25, is_tax_inclusive: false, adjustments: [], tax_lines: [{ rate: 10 }], detail: { quantity: 4, return_received_quantity: recorded ? returned / 2500 : 0 } }]
          order.returns = recorded ? [{ id: "return_fixture", items: [0, 1].map((n) => ({ id: `return_line_${n}`, item_id: "item_fixture", quantity: 1, received_quantity: returned >= (n + 1) * 2500 ? 1 : 0 })) }] : []
          await run()
          const before = await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })
          await run()
          const after = await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })
          expect(after).toEqual(before)
          const balance = state === "available" ? target : 0
          const clawback = state === "spent" ? 120 - target : 0
          expect(await service.retrieveLoyaltyEarning(earning.id)).toMatchObject({ target_cents: target })
          expect(await service.retrieveLoyaltyAccount(account.id)).toMatchObject({ store_credit_cents: balance, clawback_cents: clawback })
          expect(after.reduce((sum, entry) => sum + entry.delta_credit_cents, 0)).toBe(balance)
          expect(after.reduce((sum, entry) => sum + entry.delta_clawback_cents, 0)).toBe(clawback)
        }
      })

      it.each([0, 40])("rounds the half-cent target once in the real ledger with %i applied credit", async (credit) => {
        await service.saveSettings({ program_enabled: true, earn_tiers: [{ from_cents: 0, rate_percent: credit ? 2 : 1.2 }] })
        const now = new Date()
        const order = makeOrder({ id: "order_boundary", customer_id: "cus_boundary", items: 100, credit, shipping: 12.99, capturedAt: now.toISOString() })
        const scope = { resolve: (key: string) => {
          if (key === LOYALTY_MODULE) return service
          if (key === ContainerRegistrationKeys.QUERY) return { graph: async ({ entity }: { entity: string }) => ({ data: entity === "order" ? [order] : [] }) }
          if (key === Modules.ORDER) return fakeReturns({ [order.id]: order })
          if (key === ContainerRegistrationKeys.LOGGER) return { info() {}, warn() {}, error() {} }
          throw new Error(`Missing test dependency: ${key}`)
        } }
        const run = () => reconcileOrderRewards(scope as never, order.id, now)
        await run()
        const [account] = await service.listLoyaltyAccounts({ customer_id: "cus_boundary" })
        await service.adjust({ account_id: account.id, delta_credit_cents: -120, reason: "redeemed" })
        order.payment_collections[0].refunded_amount = 48.75
        order.payment_collections[0].payments[0].refunds = [{ id: "boundary_refund", amount: 48.75,
          metadata: { rewards_allocation: { items_cents: 4875, shipping_cents: 0, tax_cents: 0, return_links: [{ return_item_id: "boundary_return", amount_cents: 4875 }] } } }]
        order.items = [{ id: "boundary_item", unit_price: 48.75, detail: { quantity: 1, return_received_quantity: 1 } },
          { id: "kept_item", unit_price: 51.25, detail: { quantity: 1, return_received_quantity: 0 } }]
        order.returns = [{ id: "boundary", items: [{ id: "boundary_return", item_id: "boundary_item", quantity: 1, received_quantity: 1 }] }]
        await run()
        await run()
        expect((await service.listLoyaltyEarnings({ order_id: order.id }))[0].target_cents).toBe(62)
        expect(await service.retrieveLoyaltyAccount(account.id)).toMatchObject({ store_credit_cents: 0, clawback_cents: 58 })
        const entries = await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })
        expect(entries).toHaveLength(3)
        expect(entries.reduce((sum, entry) => sum + entry.delta_credit_cents, 0)).toBe(0)
        expect(entries.reduce((sum, entry) => sum + entry.delta_clawback_cents, 0)).toBe(58)
        // Repair a target booked by the old floating-point calculation after this earning was spent.
        const [earning] = await service.listLoyaltyEarnings({ order_id: order.id })
        await service.settleEarning({ earning_id: earning.id, target_cents: 61, released: true, reversed: false })
        expect((await service.retrieveLoyaltyAccount(account.id)).clawback_cents).toBe(59)
        await run()
        await run()
        const repaired = await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })
        expect(repaired).toHaveLength(5)
        expect(repaired.reduce((sum, entry) => sum + entry.delta_clawback_cents, 0)).toBe(58)
        expect(await service.retrieveLoyaltyAccount(account.id)).toMatchObject({ store_credit_cents: 0, clawback_cents: 58 })
      })

      it.each(["pending", "available", "spent"])("reconciles a full cash refund against the real ledger while credit is %s", async (state) => {
        await service.saveSettings({ program_enabled: true, hold_days: state === "pending" ? 7 : 0 })
        const now = new Date()
        const order = makeOrder({
          id: "order_cash_refund",
          customer_id: "cus_cash_refund",
          items: 100,
          credit: 40,
          shipping: 0,
          capturedAt: now.toISOString(),
        })
        const scope = { resolve: (key: string) => {
          if (key === LOYALTY_MODULE) return service
          if (key === ContainerRegistrationKeys.QUERY) return { graph: async ({ entity }: { entity: string }) => ({ data: entity === "order" ? [order] : [] }) }
          if (key === Modules.ORDER) return fakeReturns({ [order.id]: order })
          if (key === ContainerRegistrationKeys.LOGGER) return { info() {}, warn() {}, error() {} }
          throw new Error(`Missing test dependency: ${key}`)
        } }
        const run = (at = now) => reconcileOrderRewards(scope as never, order.id, at)
        await run()
        const [account] = await service.listLoyaltyAccounts({ customer_id: "cus_cash_refund" })
        const [earning] = await service.listLoyaltyEarnings({ order_id: order.id })
        expect(earning.earned_cents).toBe(120)
        if (state === "spent") {
          await service.adjust({ account_id: account.id, delta_credit_cents: -120, reason: "redeemed", idempotency_key: "redeem:another-order" })
        }
        const original = await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null, order: { created_at: "ASC" } })
        order.payment_collections[0].refunded_amount = 60
        await run()
        await run(new Date(now.getTime() + 8 * 86_400_000))
        expect(await service.retrieveLoyaltyAccount(account.id)).toMatchObject({ store_credit_cents: 0, clawback_cents: state === "spent" ? 120 : 0 })
        expect(await service.retrieveLoyaltyEarning(earning.id)).toMatchObject({ target_cents: 0, applied_cents: 0, status: "reversed" })
        const entries = await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null, order: { created_at: "ASC" } })
        for (const entry of original) expect(entries.find((row) => row.id === entry.id)).toEqual(entry)
        expect(entries).toHaveLength(original.length + (state === "pending" ? 0 : 1))
        if (state !== "pending") expect(entries.find((entry) => entry.idempotency_key === `earn:${order.id}:2`)).toMatchObject({
          reason: "earn_reversed",
          delta_credit_cents: state === "spent" ? 0 : -120,
          delta_clawback_cents: state === "spent" ? 120 : 0,
        })
      })

      it.each(["pending", "available", "spent"])("settles final allocated cash refunds with gaps in every historical position while %s", async (state) => {
        await service.saveSettings({ program_enabled: true, hold_days: state === "pending" ? 7 : 0 })
        const now = new Date()
        for (const missing of [0, 1, 2]) {
          const order = makeOrder({ id: `order_gap_${missing}`, customer_id: `cus_gap_${missing}`, items: 100, credit: 40, shipping: 12.99, capturedAt: now.toISOString() })
          order.tax_total = 10
          order.total = 82.99
          order.payment_collections[0].captured_amount = 82.99
          const scope = { resolve: (key: string) => {
            if (key === LOYALTY_MODULE) return service
            if (key === ContainerRegistrationKeys.QUERY) return { graph: async ({ entity }: { entity: string }) => ({ data: entity === "order" ? [order] : [] }) }
            if (key === Modules.ORDER) return fakeReturns({ [order.id]: order })
            if (key === ContainerRegistrationKeys.LOGGER) return { info() {}, warn() {}, error() {} }
            throw new Error(`Missing test dependency: ${key}`)
          } }
          await reconcileOrderRewards(scope as never, order.id, now)
          const [account] = await service.listLoyaltyAccounts({ customer_id: order.customer_id })
          const [earning] = await service.listLoyaltyEarnings({ order_id: order.id })
          if (state === "spent") await service.adjust({ account_id: account.id, delta_credit_cents: -120, reason: "redeemed" })
          order.payment_collections[0].refunded_amount = 25
          order.payment_collections[0].payments[0].refunds = [5, 10, 10].map((amount, index) => ({
            id: `earlier_${index}`, amount, ...(index === missing ? {} : { metadata: { rewards_allocation: {
              items_cents: amount * 100, shipping_cents: 0, tax_cents: 0, return_links: [],
            } } }),
          }))
          const prepared = await prepareAllocatedRefund(scope as never, order.id, {
            payment_id: "pay_1", amount: 57.99, note: allocationNote({ items_cents: 3500, shipping_cents: 1299, tax_cents: 1000, return_links: [] }, "Remaining cash"),
          })
          expect(prepared.note).toBe("Remaining cash")
          order.payment_collections[0].payments[0].refunds.push({ id: "final", amount: 57.99, metadata: prepared.metadata })
          order.payment_collections[0].refunded_amount = 82.99
          await reconcileOrderRewards(scope as never, order.id, now)
          const entries = await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })
          await reconcileOrderRewards(scope as never, order.id, now)
          expect(await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })).toEqual(entries)
          expect(await service.retrieveLoyaltyEarning(earning.id)).toMatchObject({ target_cents: 0, applied_cents: 0, status: "reversed" })
          expect(await service.retrieveLoyaltyAccount(account.id)).toMatchObject({ store_credit_cents: 0, clawback_cents: state === "spent" ? 120 : 0 })
          expect(await ledgerSum(account.id)).toBe(0)
          expect(entries.reduce((sum, entry) => sum + entry.delta_clawback_cents, 0)).toBe(state === "spent" ? 120 : 0)
        }
      })

      it("rejects foreign hold ownership until inherited credit is released", async () => {
        const a = await fund("cus_foreign_a", 1000)
        const b = await fund("cus_foreign_b", 1000)
        const held = await service.reserveHold({ account_id: a, customer_id: "cus_foreign_a", cart_id: "cart_foreign", amount_cents: 600 })
        await expect(service.reserveHold({ account_id: b, customer_id: "cus_foreign_b", cart_id: "cart_foreign", amount_cents: 600 })).rejects.toThrow(/ownership/)
        expect((await service.retrieveLoyaltyHold(held.id)).account_id).toBe(a)
        expect((await service.summarize(b)).reserved_cents).toBe(0)
        await service.releaseHold("cart_foreign")
        const own = await service.reserveHold({ account_id: b, customer_id: "cus_foreign_b", cart_id: "cart_foreign", amount_cents: 600 })
        expect(own.account_id).toBe(b)
        expect((await service.summarize(a)).reserved_cents).toBe(0)
      })

      it("preserves an identical paid reservation after a later reversal creates a shortfall", async () => {
        const id = await fund("cus_paid_terms", 1000)
        const hold = await service.reserveHold({ account_id: id, customer_id: "cus_paid_terms", cart_id: "cart_paid_terms", amount_cents: 800 })
        await service.adjust({ account_id: id, delta_credit_cents: -1300, clawback_mode: "take_back", reason: "earn_reversed" })
        const renewed = await service.reserveHold({ account_id: id, customer_id: "cus_paid_terms", cart_id: "cart_paid_terms", amount_cents: 800, hold_id: hold.id, preserve_terms: true })
        expect(renewed.id).toBe(hold.id)
        await expect(service.reserveHold({ account_id: id, customer_id: "cus_paid_terms", cart_id: "cart_paid_terms", amount_cents: 700, hold_id: hold.id, preserve_terms: true })).rejects.toThrow(/Recorded/)
        const result = await service.consumeHold({ account_id: id, cart_id: "cart_paid_terms", order_id: "order_paid_terms", amount_cents: 800 })
        expect(result.shortfall_cents).toBe(800)
        expect((await service.retrieveLoyaltyAccount(id)).clawback_cents).toBe(1100)
      })

      it("renews a released reservation with its recorded reference", async () => {
        const id = await fund("cus_released", 1000)
        const hold = await service.reserveHold({ account_id: id, customer_id: "cus_released", cart_id: "cart_released", amount_cents: 1000 })
        await service.releaseHold("cart_released")
        const renewed = await service.reserveHold({ account_id: id, customer_id: "cus_released", cart_id: "cart_released", amount_cents: 1000, hold_id: hold.id })
        expect(renewed.id).toBe(hold.id)
        expect(renewed.status).toBe("active")
        expect((await service.summarize(id)).reserved_cents).toBe(1000)
      })

      it("serializes concurrent admin deductions with the reservation check", async () => {
        const id = await fund("cus_admin_race", 10000)
        await service.reserveHold({ account_id: id, customer_id: "cus_admin_race", cart_id: "cart_admin", amount_cents: 8000 })
        const results = await Promise.allSettled([1, 2].map((n) => service.adjust({ account_id: id, delta_credit_cents: -2000, reason: "admin_adjustment", protect_reservations: true, idempotency_key: `admin:race:${n}` })))
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
        expect((await service.summarize(id)).store_credit_cents).toBe(8000)
        expect((await service.summarize(id)).reserved_cents).toBe(8000)
      })

      it("renewal prevents stale expiry from freeing credit during completion", async () => {
        const id = await fund("cus_expiry", 1000)
        const hold = await service.reserveHold({ account_id: id, customer_id: "cus_expiry", cart_id: "cart_expiry", amount_cents: 1000 })
        const old = new Date("2020-01-01T00:00:00Z")
        await MikroOrmWrapper.getManager().execute("UPDATE loyalty_rewards_test.loyalty_hold SET updated_at = ? WHERE id = ?", [old, hold.id])
        await service.reserveHold({ account_id: id, customer_id: "cus_expiry", cart_id: "cart_expiry", amount_cents: 1000 })
        expect(await service.expireHold({ id: hold.id, account_id: id, updated_at: old, cutoff: new Date("2020-01-02T00:00:00Z") }, async () => true)).toBe(false)
        await expect(service.reserveHold({ account_id: id, customer_id: "cus_expiry", cart_id: "cart_second", amount_cents: 1000 })).rejects.toThrow(/Not enough/)
        await service.consumeHold({ account_id: id, cart_id: "cart_expiry", order_id: "order_expiry", amount_cents: 1000 })
        expect((await service.retrieveLoyaltyAccount(id)).clawback_cents).toBe(0)
      })

      it("serializes expiry against renewal and a competing reservation", async () => {
        const id = await fund("cus_expiry_race", 1000)
        const hold = await service.reserveHold({ account_id: id, customer_id: "cus_expiry_race", cart_id: "cart_race_a", amount_cents: 1000 })
        const old = new Date("2020-01-01T00:00:00Z")
        await MikroOrmWrapper.getManager().execute("UPDATE loyalty_rewards_test.loyalty_hold SET updated_at = ? WHERE id = ?", [old, hold.id])
        let enter!: () => void
        let continueExpiry!: () => void
        const entered = new Promise<void>((r) => { enter = r })
        const waiting = new Promise<void>((r) => { continueExpiry = r })
        const expire = service.expireHold({ id: hold.id, account_id: id, updated_at: old, cutoff: new Date("2020-01-02T00:00:00Z") }, async () => { enter(); await waiting; return true })
        await entered
        const renew = service.reserveHold({ account_id: id, customer_id: "cus_expiry_race", cart_id: "cart_race_a", amount_cents: 1000, hold_id: hold.id })
        continueExpiry()
        await expire
        await renew
        await expect(service.reserveHold({ account_id: id, customer_id: "cus_expiry_race", cart_id: "cart_race_b", amount_cents: 1000 })).rejects.toThrow(/Not enough/)
        expect((await service.summarize(id)).reserved_cents).toBe(1000)
      })

      it("expiry rechecks completion and payment inside the account lock", async () => {
        const id = await fund("cus_expiry_paid", 1000)
        const hold = await service.reserveHold({ account_id: id, customer_id: "cus_expiry_paid", cart_id: "cart_expiry_paid", amount_cents: 600 })
        const snapshot = await service.retrieveLoyaltyHold(hold.id)
        const check = jest.fn(async () => false)
        expect(await service.expireHold({ id: hold.id, account_id: id, updated_at: snapshot.updated_at, cutoff: new Date("2099-01-01") }, check)).toBe(false)
        expect(check).toHaveBeenCalledTimes(1)
        expect((await service.summarize(id)).reserved_cents).toBe(600)
      })

      it("recovers an old interrupted earning credit before cancellation", async () => {
        const id = await fund("cus_progress", 0)
        const row = await service.createLoyaltyEarnings({ account_id: id, customer_id: "cus_progress", order_id: "order_progress", basis_cents: 10000, rate_percent: 2, earned_cents: 200, target_cents: 200 })
        await service.adjust({ account_id: id, delta_credit_cents: 200, reason: "earned", idempotency_key: "earn:order_progress:1", metadata: { step: 1 } })
        await service.settleEarning({ earning_id: row.id, target_cents: 0, released: false, reversed: true })
        expect((await service.retrieveLoyaltyAccount(id)).store_credit_cents).toBe(0)
        expect(await service.retrieveLoyaltyEarning(row.id)).toMatchObject({ applied_cents: 0, seq: 2, status: "reversed" })
        await service.settleEarning({ earning_id: row.id, target_cents: 0, released: false, reversed: true })
        expect(await service.listLoyaltyLedgerEntries({ account_id: id }, { take: null })).toHaveLength(2)
      })

      it("rolls the ledger and balance back when earning progress fails", async () => {
        const id = await fund("cus_progress_rollback", 0)
        const row = await service.createLoyaltyEarnings({ account_id: id, customer_id: "cus_progress_rollback", order_id: "order_rollback", basis_cents: 10000, rate_percent: 2, earned_cents: 200, target_cents: 200 })
        const spy = jest.spyOn(medusaApp.modules[LOYALTY_MODULE], "updateLoyaltyEarnings").mockRejectedValueOnce(new Error("interrupted progress write"))
        await expect(service.settleEarning({ earning_id: row.id, target_cents: 200, released: true, reversed: false })).rejects.toThrow("interrupted progress write")
        spy.mockRestore()
        expect((await service.retrieveLoyaltyAccount(id)).store_credit_cents).toBe(0)
        expect(await service.listLoyaltyLedgerEntries({ account_id: id })).toHaveLength(0)
        expect((await service.retrieveLoyaltyEarning(row.id)).applied_cents).toBe(0)
      })
    })

    describe("idempotency", () => {
      it("a key writes one entry however many times it is sent", async () => {
        const id = await fund("cus_idem", 0)
        const first = await service.adjust({ account_id: id, delta_credit_cents: 500, reason: "earned", idempotency_key: "earn:o1:1" })
        const second = await service.adjust({ account_id: id, delta_credit_cents: 500, reason: "earned", idempotency_key: "earn:o1:1" })
        expect(first.duplicate).toBe(false)
        expect(second.duplicate).toBe(true)
        expect(second.entry.id).toBe(first.entry.id)
        expect((await service.retrieveLoyaltyAccount(id)).store_credit_cents).toBe(500)
      })

      it("concurrent calls with one key credit once", async () => {
        const id = await fund("cus_idem_race", 0)
        const results = await Promise.all(
          Array.from({ length: 8 }, () =>
            service.adjust({ account_id: id, delta_credit_cents: 300, reason: "earned", idempotency_key: "earn:o2:1" })
          )
        )
        expect(results.filter((r) => !r.duplicate)).toHaveLength(1)
        expect((await service.retrieveLoyaltyAccount(id)).store_credit_cents).toBe(300)
        expect(await ledgerSum(id)).toBe(300)
      })
    })

    describe("clawback: the balance never goes negative", () => {
      it("a take-back beyond the balance records the shortfall as a clawback, then new credit repays it first", async () => {
        const id = await fund("cus_claw", 100)
        const back = await service.adjust({
          account_id: id,
          delta_credit_cents: -300,
          clawback_mode: "take_back",
          reason: "earn_reversed",
          idempotency_key: "earn:o3:2",
        })
        expect(back.entry.delta_credit_cents).toBe(-100)
        expect(back.entry.delta_clawback_cents).toBe(200)
        let acct = await service.retrieveLoyaltyAccount(id)
        expect(acct.store_credit_cents).toBe(0)
        expect(acct.clawback_cents).toBe(200)

        await service.adjust({ account_id: id, delta_credit_cents: 150, clawback_mode: "repay", reason: "earned", idempotency_key: "earn:o4:1" })
        acct = await service.retrieveLoyaltyAccount(id)
        expect(acct.store_credit_cents).toBe(0)
        expect(acct.clawback_cents).toBe(50)

        await service.adjust({ account_id: id, delta_credit_cents: 100, clawback_mode: "repay", reason: "earned", idempotency_key: "earn:o5:1" })
        acct = await service.retrieveLoyaltyAccount(id)
        expect(acct.store_credit_cents).toBe(50)
        expect(acct.clawback_cents).toBe(0)
        expect(await ledgerSum(id)).toBe(acct.store_credit_cents)
      })

      it("an outstanding clawback blocks reserving credit", async () => {
        const id = await fund("cus_claw_block", 500)
        await service.adjust({ account_id: id, delta_credit_cents: -900, clawback_mode: "take_back", reason: "earn_reversed" })
        await service.adjust({ account_id: id, delta_credit_cents: 700, reason: "admin_adjustment" })
        await expect(
          service.reserveHold({ account_id: id, customer_id: "cus_claw_block", cart_id: "cart_blocked", amount_cents: 100 })
        ).rejects.toThrow(/refund adjustment/)
      })
    })

    describe("reservations: two checkouts cannot spend the same credit", () => {
      it("exactly one of two concurrent reservations of the whole balance succeeds", async () => {
        const id = await fund("cus_hold_race", 1000)
        const results = await Promise.allSettled([
          service.reserveHold({ account_id: id, customer_id: "cus_hold_race", cart_id: "cart_a", amount_cents: 700 }),
          service.reserveHold({ account_id: id, customer_id: "cus_hold_race", cart_id: "cart_b", amount_cents: 700 }),
        ])
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
        const summary = await service.summarize(id)
        expect(summary.reserved_cents).toBe(700)
        expect(summary.available_cents).toBe(300)
      })

      it("many concurrent reservations never reserve more than the balance", async () => {
        const id = await fund("cus_hold_many", 1000)
        const results = await Promise.allSettled(
          Array.from({ length: 10 }, (_, i) =>
            service.reserveHold({ account_id: id, customer_id: "cus_hold_many", cart_id: `cart_m${i}`, amount_cents: 300 })
          )
        )
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3)
        expect((await service.summarize(id)).reserved_cents).toBe(900)
      })

      it("re-reserving a cart replaces its own hold, releasing frees the credit", async () => {
        const id = await fund("cus_hold_replace", 1000)
        await service.reserveHold({ account_id: id, customer_id: "cus_hold_replace", cart_id: "cart_r", amount_cents: 400 })
        await service.reserveHold({ account_id: id, customer_id: "cus_hold_replace", cart_id: "cart_r", amount_cents: 900 })
        expect((await service.summarize(id)).reserved_cents).toBe(900)
        expect((await service.availableForCart(id, "cart_r")).available_cents).toBe(1000)
        expect(await service.releaseHold("cart_r")).toBe(true)
        expect((await service.summarize(id)).available_cents).toBe(1000)
        expect(await service.releaseHold("cart_r")).toBe(false)
      })
    })

    describe("debit at placement and restore on cancel", () => {
      it("consumes the hold once, whatever the number of events", async () => {
        const id = await fund("cus_consume", 1000)
        await service.reserveHold({ account_id: id, customer_id: "cus_consume", cart_id: "cart_c", amount_cents: 600 })
        const runs = await Promise.all(
          Array.from({ length: 4 }, () => service.consumeHold({ account_id: id, cart_id: "cart_c", order_id: "order_c", amount_cents: 600 }))
        )
        expect(runs.filter((r) => !r.duplicate)).toHaveLength(1)
        const acct = await service.retrieveLoyaltyAccount(id)
        expect(acct.store_credit_cents).toBe(400)
        const summary = await service.summarize(id)
        expect(summary.reserved_cents).toBe(0)
        const [hold] = await service.listLoyaltyHolds({ cart_id: "cart_c" }, { take: 1 })
        expect(hold.status).toBe("consumed")
        expect(hold.order_id).toBe("order_c")
        expect(await ledgerSum(id)).toBe(400)
      })

      it("restores what was redeemed when the order is cancelled, once", async () => {
        const id = await fund("cus_restore", 1000)
        await service.reserveHold({ account_id: id, customer_id: "cus_restore", cart_id: "cart_x", amount_cents: 600 })
        await service.consumeHold({ account_id: id, cart_id: "cart_x", order_id: "order_x", amount_cents: 600 })
        const first = await service.restoreRedemption("order_x")
        const second = await service.restoreRedemption("order_x")
        expect(first).toEqual({ restored_cents: 600, duplicate: false })
        expect(second?.duplicate).toBe(true)
        expect((await service.retrieveLoyaltyAccount(id)).store_credit_cents).toBe(1000)
        expect(await service.restoreRedemption("order_never_redeemed")).toBeNull()
      })

      it("a balance lowered after the hold turns the shortfall into a clawback, and a cancel clears it", async () => {
        const id = await fund("cus_short", 1000)
        await service.reserveHold({ account_id: id, customer_id: "cus_short", cart_id: "cart_s", amount_cents: 800 })
        // Staff take credit away behind the reservation (the admin route would refuse; the service must still hold the line).
        await service.adjust({ account_id: id, delta_credit_cents: -700, reason: "admin_adjustment" })
        const result = await service.consumeHold({ account_id: id, cart_id: "cart_s", order_id: "order_s", amount_cents: 800 })
        expect(result.debited_cents).toBe(300)
        expect(result.shortfall_cents).toBe(500)
        let acct = await service.retrieveLoyaltyAccount(id)
        expect(acct.store_credit_cents).toBe(0)
        expect(acct.clawback_cents).toBe(500)

        const restored = await service.restoreRedemption("order_s")
        expect(restored?.restored_cents).toBe(300)
        acct = await service.retrieveLoyaltyAccount(id)
        expect(acct.store_credit_cents).toBe(300)
        expect(acct.clawback_cents).toBe(0)
      })
    })

    describe("settings", () => {
      it("defaults to OFF with the old app's rates and stamps the moment the programme is switched on", async () => {
        const before = await service.getSettings()
        expect(before.program_enabled).toBe(false)
        expect(before.earn_tiers.map((t) => t.rate_percent)).toEqual([1.5, 2, 3, 5])
        const on = await service.saveSettings({ program_enabled: true }, new Date("2026-10-11T00:00:00Z"))
        expect(on.program_enabled).toBe(true)
        expect(new Date(on.program_enabled_since as string).toISOString()).toBe("2026-10-11T00:00:00.000Z")
        // Saving again does not move the start.
        const again = await service.saveSettings({ hold_days: 3 }, new Date("2026-10-20T00:00:00Z"))
        expect(new Date(again.program_enabled_since as string).toISOString()).toBe("2026-10-11T00:00:00.000Z")
        expect(again.hold_days).toBe(3)
        // Off then on again moves it.
        await service.saveSettings({ program_enabled: false })
        const reopened = await service.saveSettings({ program_enabled: true }, new Date("2026-11-01T00:00:00Z"))
        expect(new Date(reopened.program_enabled_since as string).toISOString()).toBe("2026-11-01T00:00:00.000Z")
      })
    })
  },
})
