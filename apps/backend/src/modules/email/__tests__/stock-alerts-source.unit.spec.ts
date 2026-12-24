import { readFileSync } from "fs"
import { join } from "path"

// Regression: a code comment must not point at a lane report or an id that no repo file defines.
describe("stock-alerts template comments", () => {
  const src = readFileSync(join(__dirname, "..", "templates", "stock-alerts.ts"), "utf8")

  it("does not depend on a report outside the repo", () => {
    expect(src).not.toMatch(/the report'?s/i)
    expect(src).not.toMatch(/\bSA\d+\b/)
  })

  it("states the open one-tap reorder choice in the comment itself", () => {
    expect(src).toMatch(/owner chooses between a signed-in deep link that reorders and this orders-page link/)
  })
})
