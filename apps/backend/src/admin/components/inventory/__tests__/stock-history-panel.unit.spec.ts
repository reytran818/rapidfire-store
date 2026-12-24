import { readFileSync } from "node:fs"
import { join } from "node:path"

// The panel is mounted by product and inventory-item widgets that desk and marketing can open, and the stock history
// route needs inventory.history. Guard the wiring: no history request or link without that permission.
describe("stock history panel permission wiring", () => {
  const source = readFileSync(join(__dirname, "../stock-history-panel.tsx"), "utf8")

  it("only queries movements for a loaded profile holding inventory.history", () => {
    expect(source).toMatch(/permissions\.includes\("inventory\.history"\)/)
    expect(source).toMatch(/enabled: canSeeHistory,\s+queryKey: \["stock-movements-widget"/)
  })

  it("hides the link to the history page without it", () => {
    expect(source).toMatch(/canSeeHistory && <Link to="\/inventory-ledger"/)
  })
})
