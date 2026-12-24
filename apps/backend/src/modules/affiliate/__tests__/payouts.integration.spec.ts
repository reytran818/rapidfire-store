import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import AffiliateModuleService from "../service"
import Affiliate from "../models/affiliate"
import AffiliateCode from "../models/affiliate-code"
import AffiliateCartAttribution from "../models/affiliate-cart-attribution"
import AffiliateClickDay from "../models/affiliate-click-day"
import AffiliateReferral from "../models/affiliate-referral"
import AffiliateLedgerEntry from "../models/affiliate-ledger-entry"
import AffiliatePayout from "../models/affiliate-payout"
import AffiliateSetting from "../models/affiliate-setting"
import { recordPayout } from "../../../lib/affiliate/payouts"
import { installErasureWriteGuards } from "../../../lib/data-requests/writer-guard"
import { recordKey } from "../../../lib/data-requests/erasure-state"
import { fakeScope, makeOrder, paid } from "./fakes"

jest.setTimeout(60000)

// Generated index statements use the default schema. Require a disposable database so
// the module runner can rebuild public without touching the application's own tables.
const testDatabase = process.env.DB_TEMP_NAME
if (!testDatabase?.startsWith("rf_itest_")) throw new Error("Set DB_TEMP_NAME to a disposable rf_itest_ database")

moduleIntegrationTestRunner<AffiliateModuleService>({
  dbName: testDatabase,
  schema: "public",
  moduleName: "affiliate",
  moduleModels: [Affiliate, AffiliateCode, AffiliateCartAttribution, AffiliateClickDay, AffiliateReferral, AffiliateLedgerEntry, AffiliatePayout, AffiliateSetting],
  resolve: "./src/modules/affiliate",
  testSuite: ({ service }) => {
    const failFinalUpdate = (orders: Record<string, any>) => fakeScope(new Proxy(service, {
      get(target, property) {
        const value = Reflect.get(target, property)
        if (property === "updateAffiliateReferrals") return async (...args: any[]) => {
          if (args[0].payout_id) throw new Error("interrupted referral update")
          return value.apply(target, args)
        }
        return typeof value === "function" ? value.bind(target) : value
      },
    }) as never, orders)

    const setup = async () => {
      await service.saveSettings({ hold_days: 0 })
      const affiliate = await service.createAffiliates({ name: "Test affiliate", email: "affiliate@example.com", status: "active" })
      const order = paid(makeOrder({ email: "buyer@example.com" }), "2026-09-01T00:00:00Z")
      const referral = await service.createAffiliateReferrals({
        affiliate_id: affiliate.id, code_id: "code_fixture", code_key: "fixture", order_id: order.id,
        currency_code: "usd", status: "approved", basis_amount: 100, rate_percent: 10,
        accrued_amount: 10, commission_amount: 10, ordered_at: new Date("2026-10-01T12:00:00Z"),
      })
      const scope = fakeScope(service as never, { [order.id]: order })
      const input = { affiliateId: affiliate.id, referralIds: [referral.id], method: "manual", paidOn: new Date("2026-10-10"), createdBy: null, amount: 10 }
      return { scope, input, referral, order }
    }

    it("rolls back every payout write when the final referral update fails and replays a committed retry", async () => {
      const { scope, input, referral, order } = await setup()
      const failingScope = failFinalUpdate({ [order.id]: order })
      await expect(recordPayout(failingScope, input)).rejects.toThrow("interrupted referral update")
      expect(await service.listAffiliatePayouts({ affiliate_id: input.affiliateId })).toHaveLength(0)
      expect(await service.listAffiliateLedgerEntries({ affiliate_id: input.affiliateId })).toHaveLength(0)
      expect((await service.retrieveAffiliateReferral(referral.id)).payout_id).toBeNull()
      const first = await recordPayout(scope, input)
      expect((await recordPayout(scope, input)).id).toBe(first.id)
      expect(await service.listAffiliatePayouts({ affiliate_id: input.affiliateId })).toHaveLength(1)
      expect(await service.listAffiliateLedgerEntries({ kind: "payout" })).toHaveLength(1)
    })

    it("preserves retained financial writes with Medusa's real transaction context after buyer erasure", async () => {
      const { scope, input, referral, order } = await setup()
      order.email = null
      order.customer_id = null
      const marker = recordKey(order.id)
      const overrides = new Map<PropertyKey, unknown>()
      const guardedService = new Proxy(service, {
        get: (target, property) => overrides.has(property) ? overrides.get(property) : Reflect.get(target, property),
        set: (_target, property, value) => { overrides.set(property, value); return true },
      })
      const resolve = scope.resolve
      scope.resolve = ((key: string) => {
        if (key === "affiliate") return guardedService
        if (key === "locking") return { execute: async (_key: string, run: () => Promise<unknown>) => run() }
        if (key === "emailLifecycle") return {
          listEmailSuppressions: async ({ email }: { email: string[] }) => email.includes(marker) ? [{ id: "suppression_fixture" }] : [],
        }
        return resolve(key)
      }) as typeof scope.resolve
      installErasureWriteGuards(scope, ["affiliate"])
      await expect(guardedService.updateAffiliateReferrals({ id: referral.id, reason: "Private text" })).rejects.toThrow("removed")
      const payout = await recordPayout(scope, input)
      expect(Number(payout.amount)).toBe(10)
      expect((await service.retrieveAffiliateReferral(referral.id)).status).toBe("paid")
      expect(order.email).toBeNull()
      expect(order.customer_id).toBeNull()
    })

    it("uses independent Postgres sessions for concurrent financial transactions", async () => {
      let arrived = 0
      let release!: () => void
      const bothEntered = new Promise<void>((resolve) => { release = resolve })
      const sessions = await Promise.all(["affiliate_session_a", "affiliate_session_b"].map((id) =>
        service.withFinancialTransaction(id, async (context) => {
          const [row] = await context.transactionManager!.execute("SELECT pg_backend_pid() AS pid")
          arrived += 1
          if (arrived === 2) release()
          await bothEntered
          return row.pid
        })
      ))
      expect(new Set(sessions).size).toBe(2)
    })

    it("serializes concurrent payout transactions with no Redis or process-local lock", async () => {
      const { scope, input } = await setup()
      const payouts = await Promise.all([recordPayout(scope, input), recordPayout(scope, input)])
      expect(payouts[0].id).toBe(payouts[1].id)
      expect(await service.listAffiliatePayouts({ affiliate_id: input.affiliateId })).toHaveLength(1)
      expect(await service.listAffiliateLedgerEntries({ kind: "payout" })).toHaveLength(1)
    })

    it("reconciles and settles a paid referral's stale clawback in the payout transaction", async () => {
      const { scope, input, order } = await setup()
      await recordPayout(scope, input)
      paid(order, "2026-09-01T00:00:00Z", 50)
      const nextOrder = paid(makeOrder({ id: "order_next", email: "buyer@example.com" }), "2026-09-02T00:00:00Z")
      const next = await service.createAffiliateReferrals({
        affiliate_id: input.affiliateId, code_id: "code_fixture", code_key: "fixture", order_id: nextOrder.id,
        currency_code: "usd", status: "approved", basis_amount: 100, rate_percent: 10,
        accrued_amount: 10, commission_amount: 10, ordered_at: new Date("2026-10-02T12:00:00Z"),
      })
      const nextScope = fakeScope(service as never, { [order.id]: order, [nextOrder.id]: nextOrder })
      const failingScope = failFinalUpdate({ [order.id]: order, [nextOrder.id]: nextOrder })
      await expect(recordPayout(failingScope, { ...input, referralIds: [next.id], amount: 5 })).rejects.toThrow("interrupted referral update")
      const beforeRetry = await service.retrieveAffiliateReferral(input.referralIds[0])
      expect(Number(beforeRetry.commission_amount)).toBe(10)
      expect(Number(beforeRetry.clawback_settled_amount)).toBe(0)
      expect(await service.listAffiliatePayouts({ affiliate_id: input.affiliateId })).toHaveLength(1)
      const payout = await recordPayout(nextScope, { ...input, referralIds: [next.id], amount: 5 })
      expect(Number(payout.amount)).toBe(5)
      expect(Number(payout.clawback_netted)).toBe(5)
      expect(Number((await service.retrieveAffiliateReferral(input.referralIds[0])).clawback_settled_amount)).toBe(5)
    })
  },
})
