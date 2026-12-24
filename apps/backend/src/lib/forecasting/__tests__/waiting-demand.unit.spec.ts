import { buildForecast } from "../build"
import { buildBriefFacts, composeBrief, renderDeterministicBrief, allowedNumbers } from "../brief"
import { buyingLines, buyingListCsv } from "../csv"
import { summaryWithWaiting } from "../../stock-alerts/waiting"
import { historyStarter, input, inventory, NOW, order, product } from "./fixtures"

function forecast() {
  const orders = [historyStarter(120)]
  for (let d = 1; d < 60; d++) orders.push(order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: d }))
  return buildForecast(input({ products: [product("A", { title: "Alpha Kush 3.5g" })], inventory: [inventory("A_item", 2)], orders }))
}

describe("waiting back-in-stock requests in the brief and the CSV", () => {
  it("puts waiting_requests in the brief facts and the deterministic text", () => {
    const { summary, items } = forecast()
    const facts = buildBriefFacts(summaryWithWaiting(summary, 7), items, NOW)
    expect(facts.lost_demand.waiting_requests).toBe(7)
    expect(renderDeterministicBrief(facts)).toContain("7 back-in-stock requests waiting")
    expect(allowedNumbers(facts, renderDeterministicBrief(facts)).has("7")).toBe(true)
  })

  it("leaves the brief unchanged when the count is unknown", async () => {
    const { summary, items } = forecast()
    const facts = buildBriefFacts(summary, items, NOW)
    expect(facts.lost_demand.waiting_requests).toBeUndefined()
    expect(renderDeterministicBrief(facts)).not.toContain("back-in-stock")
    const brief = await composeBrief(summary, items, NOW, { aiEnabled: false })
    expect(brief.text).not.toContain("back-in-stock")
  })

  it("adds a per-product waiting column to the buying list", () => {
    const { items } = forecast()
    const lines = buyingLines(items, { A_item: 6 })
    const csv = buyingListCsv(lines, undefined, { A: 3 })
    const rows = csv.trim().split("\r\n")
    expect(rows[0]).toContain('"Waiting for restock (per product, first row only)"')
    expect(rows[1].endsWith('"3"')).toBe(true)
    expect(buyingListCsv(lines).trim().split("\r\n")[1].endsWith('""')).toBe(true)
  })
})
