import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { DEALS_MODULE } from ".."
import DealsModuleService from "../service"
import Deal from "../models/deal"
import DealsSetting from "../models/deals-setting"
import SizeComparison from "../models/size-comparison"

jest.setTimeout(60000)

// Isolated schema in the database named by DB_TEMP_NAME (must start with rf_itest_):
//   DB_USERNAME=$(whoami) DB_TEMP_NAME=rf_itest_compare npm run test:integration:modules -- deals/__tests__/size-comparison
moduleIntegrationTestRunner<DealsModuleService>({
  dbName: process.env.DB_TEMP_NAME,
  moduleName: DEALS_MODULE,
  moduleModels: [Deal, DealsSetting, SizeComparison],
  resolve: "./src/modules/deals",
  testSuite: ({ service }) => {
    describe("Compare sizes setting against Postgres", () => {
      it("two first saves at once both succeed and one row remains", async () => {
        const results = await Promise.allSettled([
          service.saveSizeComparison({ enabled: true, minimum_cents: 200 }),
          service.saveSizeComparison({ enabled: false, minimum_cents: 300 }),
        ])
        expect(results.map(r => r.status)).toEqual(["fulfilled", "fulfilled"])
        const rows = await service.listSizeComparisons({}, { take: null })
        expect(rows).toHaveLength(1)
        const saved = await service.getSizeComparison()
        expect([200, 300]).toContain(saved.minimum_cents)
        expect(saved.enabled).toBe(saved.minimum_cents === 200)
      })

      it("a later save still updates", async () => {
        await service.saveSizeComparison({ enabled: true, minimum_cents: 500 })
        expect(await service.getSizeComparison()).toEqual({ enabled: true, minimum_cents: 500 })
      })
    })
  },
})
