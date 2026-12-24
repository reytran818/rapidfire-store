import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { LOYALTY_MODULE } from ".."
import LoyaltyModuleService from "../service"
import LoyaltyAccount from "../models/loyalty-account"
import LoyaltyLedgerEntry from "../models/loyalty-ledger-entry"
import LoyaltyEarning from "../models/loyalty-earning"
import LoyaltyHold from "../models/loyalty-hold"
import LoyaltySetting from "../models/loyalty-setting"

jest.setTimeout(60000)

// Runs in an isolated schema in the existing database selected by DB_TEMP_NAME.
// The runner removes only this suite's synthetic rows and schema.
//   DB_USERNAME=$(whoami) npm run test:integration:modules -- loyalty/__tests__/adjust.integration
moduleIntegrationTestRunner<LoyaltyModuleService>({
  dbName: process.env.DB_TEMP_NAME,
  schema: "loyalty_adjust_test",
  moduleName: LOYALTY_MODULE,
  moduleModels: [LoyaltyAccount, LoyaltyLedgerEntry, LoyaltyEarning, LoyaltyHold, LoyaltySetting],
  resolve: "./src/modules/loyalty",
  testSuite: ({ service }) => {
    describe("loyalty adjust against Postgres", () => {
      it("never loses an update under concurrent adjustments", async () => {
        const { account } = await service.getOrCreate({ customer_id: "cus_race" })
        await Promise.all(
          Array.from({ length: 20 }, () =>
            service.adjust({ account_id: account.id, delta_credit_cents: 125, reason: "race" })
          )
        )
        const after = await service.retrieveLoyaltyAccount(account.id)
        expect(after.store_credit_cents).toBe(20 * 125)
        expect(after.points_balance).toBe(Math.round((20 * 125) / 100))
        const entries = await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })
        expect(entries).toHaveLength(20)
        expect(entries.reduce((sum, e) => sum + e.delta_credit_cents, 0)).toBe(after.store_credit_cents)
      })

      it("cannot be overdrawn by concurrent redemptions", async () => {
        const { account } = await service.getOrCreate({ customer_id: "cus_overdraw" })
        await service.adjust({ account_id: account.id, delta_credit_cents: 1000, reason: "seed" })
        const results = await Promise.allSettled(
          Array.from({ length: 5 }, () =>
            service.adjust({ account_id: account.id, delta_credit_cents: -400, reason: "redeem" })
          )
        )
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2)
        const after = await service.retrieveLoyaltyAccount(account.id)
        expect(after.store_credit_cents).toBe(200)
        const entries = await service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: null })
        expect(entries).toHaveLength(3) // seed + the two that succeeded
      })

      it("rolls the balance back when the ledger insert fails", async () => {
        const { account } = await service.getOrCreate({ customer_id: "cus_rollback" })
        await service.adjust({ account_id: account.id, delta_credit_cents: 500, reason: "seed" })
        // reason is required: the ledger insert fails after the UPDATE ran.
        await expect(
          service.adjust({ account_id: account.id, delta_credit_cents: 300, reason: undefined as unknown as string })
        ).rejects.toThrow()
        const after = await service.retrieveLoyaltyAccount(account.id)
        expect(after.store_credit_cents).toBe(500)
      })

      it("repairs the points mirror and reports ledger drift", async () => {
        const { account } = await service.getOrCreate({ customer_id: "cus_mirror" })
        await service.adjust({ account_id: account.id, delta_credit_cents: 1844, reason: "seed" })
        await service.updateLoyaltyAccounts({ id: account.id, points_balance: 99 })
        expect(await service.syncPointsMirror()).toContain(account.id)
        expect((await service.retrieveLoyaltyAccount(account.id)).points_balance).toBe(18)
        expect(await service.syncPointsMirror()).not.toContain(account.id)
        expect(await service.findLedgerDrift()).toEqual([])
      })
    })
  },
})
