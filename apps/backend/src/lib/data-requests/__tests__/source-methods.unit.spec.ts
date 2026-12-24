import EmailLifecycleModuleService from "../../../modules/email-lifecycle/service"
import { SOURCES } from "../inventory"

// Class check: every email-lifecycle source (including stock_alerts) must name an entity whose generated
// listAndCount/delete methods really exist on the module service, or every data request fails.
describe("data-request sources against the real email-lifecycle service", () => {
  const proto = EmailLifecycleModuleService.prototype as unknown as Record<string, unknown>
  const sources = SOURCES.filter((source) => source.module === "emailLifecycle")

  it("includes the stock alert section", () => {
    expect(sources.map((s) => s.section)).toContain("stock_alerts")
  })

  it.each(sources.map((s) => [s.section, s.entity]))("%s resolves list and delete methods (%s)", (_section, entity) => {
    expect(typeof proto[`listAndCount${entity}`]).toBe("function")
    expect(typeof proto[`delete${entity}`]).toBe("function")
  })
})

describe("engine entity names", () => {
  it("never repeats an emailLifecycle entity literal: they come from SOURCES", () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const text = require("fs").readFileSync(require("path").join(__dirname, "..", "engine.ts"), "utf8") as string
    for (const name of ["EmailPreferences", "AbandonedCarts", "StockAlerts", "StockAlert"]) {
      expect(text).not.toContain(`"${name}"`)
    }
  })
})
