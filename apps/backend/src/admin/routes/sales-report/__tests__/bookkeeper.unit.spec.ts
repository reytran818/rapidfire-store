import { readFileSync } from "node:fs"
import { join } from "node:path"
import { transformSync } from "@swc/core"

const React = require("react")
const { renderToStaticMarkup } = require("react-dom/server")
const { summarize } = require("../../../../lib/reports/summarize")
const { NO_MONEY_DETAIL } = require("../../../../lib/reports/types")

// Render the actual page with synthetic reports and inert UI primitives. No network or database.
function renderPage(basis: "placed" | "cash") {
  const setters: unknown[] = []
  const buttons: any[] = []
  const values: string[] = []
  const element = (tag: string) => ({ children }: any) => React.createElement(tag, {}, children)
  const ui: any = Object.fromEntries(["Alert", "Container", "Heading", "Label", "Text"].map((name) => [name, element("div")]))
  ui.Button = (props: any) => { buttons.push(props); return React.createElement("button", {}, props.children) }
  ui.Input = (props: any) => { values.push(props.value); return null }
  ui.Checkbox = () => null
  ui.Table = Object.assign(element("table"), Object.fromEntries(["Header", "Body", "Row", "HeaderCell", "Cell"].map((name) => [name, element("div")])))
  const octoberOrder = {
    ...NO_MONEY_DETAIL, id: "order_example", number: "1", day: "2026-10-31", placed_at: "2026-10-31T20:00:00Z",
    status: "completed", paid: true, total_cents: 10000, refunded_cents: 0, legacy: false, tester: false,
    method: "cash_app", buyer_key: null, first_order: true,
    captures: [{ at: "2026-11-02T20:00:00Z", day: "2026-11-02", cents: 10000 }],
  }
  const summary = summarize([octoberOrder], { from: "2026-11-01", to: "2026-11-30", basis, include_legacy: true, exclude_testers: true })
  const component = { exports: {} as any }
  const source = transformSync(readFileSync(join(__dirname, "../page.tsx"), "utf8"), {
    jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" }, module: { type: "commonjs" },
  }).code
  new Function("require", "module", "exports", source)((id: string) => {
    if (id === "react") return { ...React, useState: (initial: unknown) => [initial === "placed" ? basis : initial, (v: unknown) => setters.push(v)] }
    if (id === "@medusajs/ui") return ui
    if (id === "@medusajs/admin-sdk") return { defineRouteConfig: (c: unknown) => c }
    if (id === "@tanstack/react-query") return { useQuery: () => ({ data: { summary, top_products: [], top_variants: [] } }), useQueryClient: () => ({}) }
    if (id.endsWith("/profit-panel")) return { ProfitPanel: () => React.createElement("div", {}, "Profit fixture") }
    if (id.endsWith("/summary-parts")) return { RevenueTiles: () => null, Tile: () => null }
    if (id.endsWith("/revenue-chart")) return { RevenueChart: () => null }
    if (id.endsWith("/inventory-api")) return { money: String }
    if (id.endsWith("/weight")) return { formatStock: String }
    return require(id)
  }, component, component.exports)
  const html = renderToStaticMarkup(React.createElement(component.exports.default))
  return { html, buttons, setters, values, summary }
}

it("hides placement profit when November cash includes an October order captured in November", () => {
  const placed = renderPage("placed")
  const cash = renderPage("cash")
  expect(placed.summary.counted.revenue_cents).toBe(0)
  expect(cash.summary.counted.revenue_cents).toBe(10000)
  expect(placed.html).toContain("Profit fixture")
  expect(cash.html).not.toContain("Profit fixture")
})

it.each([
  ["2026-11-14T02:00:00Z", "2026-11-13", "2026-11-07", "2026-10-15", "2026-08-16"],
  ["2026-11-02T07:30:00Z", "2026-11-01", "2026-10-26", "2026-10-03", "2026-08-04"],
  ["2026-03-09T06:30:00Z", "2026-03-08", "2026-03-02", "2026-02-07", "2025-12-09"],
])("uses Los Angeles calendar dates for defaults and shortcuts at %s", (now, today, week, month, quarter) => {
  jest.useFakeTimers().setSystemTime(new Date(now))
  try {
    const page = renderPage("placed")
    expect(page.values).toEqual([month, today])
    for (const [label, from] of [["Today", today], ["7 days", week], ["30 days", month], ["90 days", quarter]]) {
      page.setters.length = 0
      page.buttons.find((b) => b.children === label).onClick()
      expect(page.setters).toEqual([from, today])
    }
  } finally {
    jest.useRealTimers()
  }
})
