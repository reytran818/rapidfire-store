import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { SETTINGS } from "../definitions"
import { TIMING_NOTE } from "../timing"

// One sentence says when a saved setting reaches the shop, everywhere (page, toasts, each setting's note).
describe("the Shop settings timing note", () => {
  it("is the one agreed sentence", () => {
    expect(TIMING_NOTE).toBe("Usually applies within a minute, and at most within ten minutes.")
  })

  it("is used by every setting that states a time, and none states another", () => {
    const withTime = SETTINGS.filter((s) => /minute/i.test(s.appliesNote ?? ""))
    expect(withTime.length).toBeGreaterThan(0)
    for (const setting of withTime) {
      expect(setting.appliesNote).toContain(TIMING_NOTE)
      expect((setting.appliesNote ?? "").replace(TIMING_NOTE, "")).not.toMatch(/minute/i)
    }
  })

  it("is the only timing wording on the Shop settings page", () => {
    const page = readFileSync(join(__dirname, "../../../admin/routes/shop-settings/page.tsx"), "utf8")
    expect(page).not.toMatch(/within a (few )?minutes?|within about|few minutes/i)
    expect(page.match(/TIMING_NOTE/g)!.length).toBeGreaterThanOrEqual(4)
    // no other admin page of this feature words a time differently
    for (const file of readdirSync(join(__dirname, "../../../admin/routes/shop-settings")).filter((f) => f.endsWith(".tsx"))) {
      expect(readFileSync(join(__dirname, "../../../admin/routes/shop-settings", file), "utf8")).not.toMatch(/within a (few )?minutes?\b/i)
    }
  })
})
