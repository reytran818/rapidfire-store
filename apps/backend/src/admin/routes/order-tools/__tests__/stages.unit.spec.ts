import { readFileSync } from "node:fs"
import { join } from "node:path"
import { transformSync } from "@swc/core"

const React = require("react")
const { renderToStaticMarkup } = require("react-dom/server")
const request = jest.fn()
let state: Record<string, unknown>
const element = (tag: string) => ({ children }: any) => React.createElement(tag, null, children)
const moduleUnderTest = { exports: {} as any }
const source = readFileSync(join(__dirname, "../page.tsx"), "utf8") + "\nexports.Stages = Stages\n"
const compiled = transformSync(source, {
  jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" },
  module: { type: "commonjs" },
}).code
new Function("require", "module", "exports", compiled)((id: string) => {
  if (id === "@medusajs/ui") return { Container: element("section"), Heading: element("h2"), Text: element("p") }
  if (id === "@medusajs/admin-sdk") return { defineRouteConfig: (value: unknown) => value }
  if (id === "react-router-dom") return { Link: ({ to, children }: any) => React.createElement("a", { href: to }, children) }
  if (id === "@tanstack/react-query") return { useQuery: (options: any) => { options.queryFn(); return state } }
  if (id === "../../lib/staff-api") return { staffRequest: request }
  if (id === "../../lib/staff-proposals") return {}
  return require(id)
}, moduleUnderTest, moduleUnderTest.exports)

it("renders counts and late order links from the staff screen's stage endpoint", () => {
  state = { data: { counts: { awaiting_payment: 0, paid_unpacked: 1, packed_unshipped: 0, shipped: 5000, late: 1 }, late_hours: 24, truncated: false,
    late: [{ id: "order_waiting", number: "5001", stage: "paid_unpacked", hours_waiting: 30 }] } }
  const html = renderToStaticMarkup(React.createElement(moduleUnderTest.exports.Stages))
  expect(request).toHaveBeenCalledWith("/orders/stages")
  expect(html).toContain('href="/orders/order_waiting"')
  expect(html).toContain("#5001")
  expect(html).toContain("Late paid orders")
  expect(html).toContain("Paid, not packed")
})

it.each([
  [{ isLoading: true }, "Loading..."],
  [{ isError: true }, "Could not load"],
  [{ data: { counts: { late: 0 }, late_hours: 24, late: [], truncated: false } }, "No late paid orders"],
])("renders a stage report state", (value, message) => {
  state = value
  expect(renderToStaticMarkup(React.createElement(moduleUnderTest.exports.Stages))).toContain(message)
})
