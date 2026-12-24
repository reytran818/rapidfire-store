import { readFileSync } from "node:fs"
import { join } from "node:path"
import { transformSync } from "@swc/core"
import { DEFAULT_LATE_HOURS, summarizeStages } from "../../../../lib/packing/stages"
import { orderPaymentSignals } from "../../../../lib/staff/order-desk"

const React = require("react")
const { JSDOM } = require("jsdom")
const dom = new JSDOM("<!doctype html><html><body></body></html>")
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator })
const { createRoot } = require("react-dom/client")
const { act } = React
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query")
const element = (tag: string) => ({ children }: any) => React.createElement(tag, null, children)
const ui: any = Object.fromEntries(["Alert", "Badge", "Container", "Heading", "Text"].map(name => [name, element("div")]))
Object.assign(ui, {
  Button: ({ children, ...props }: any) => React.createElement("button", { type: props.type, onClick: props.onClick }, children),
  Input: ({ onChange }: any) => {
    React.useEffect(() => { onChange({ target: { value: "42" } }) }, [])
    return null
  }, Textarea: () => null, Checkbox: () => null, Toaster: () => null,
  Select: Object.assign(element("div"), { Trigger: element("div"), Value: () => null, Content: element("div"), Item: element("div") }),
  Table: Object.assign(element("table"), { Header: element("thead"), Body: element("tbody"), Row: element("tr"), HeaderCell: element("th"), Cell: element("td") }),
  toast: { success: jest.fn(), error: jest.fn() }, usePrompt: () => async () => false,
})

it("renders the staff route's partial capture and separate paid flag in the list and number lookup", async () => {
  const signals = orderPaymentSignals({ total: 100, payment_status: "partially_captured", payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 100, captured_at: null }] }] })
  const row = { id: "order_example", display_id: 42, created_at: "2026-01-01", status: "pending", fulfillment_status: "not_fulfilled", total: 100, currency_code: "usd", ...signals }
  const stageReport = {
    generated_at: "2026-01-01T00:00:00.000Z",
    late_hours: DEFAULT_LATE_HOURS,
    truncated: false,
    ...summarizeStages([]),
  }
  const component = { exports: {} as any }
  const source = transformSync(readFileSync(join(__dirname, "../page.tsx"), "utf8"), {
    jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" }, module: { type: "commonjs" },
  }).code
  new Function("require", "module", "exports", source)((id: string) => {
    if (id === "@medusajs/ui") return ui
    if (id === "@medusajs/admin-sdk") return { defineRouteConfig: (value: unknown) => value }
    if (id === "@medusajs/icons") return { Channels: () => null }
    if (id === "react-router-dom") return { Link: element("a") }
    if (id === "../../lib/staff-proposals") return { FounderQueue: () => null }
    if (id === "../../lib/staff-api") return {
      when: () => "Recorded date", useStaffMe: () => ({ can: () => false }),
      staffRequest: async (url: string) => url.startsWith("/orders/stages") ? stageReport : url.startsWith("/flags") ? { flags: [] } : { orders: [row], next_cursor: null },
    }
    return require(id)
  }, component, component.exports)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const host = document.createElement("div")
  const root = createRoot(host)
  try {
    await act(async () => root.render(React.createElement(QueryClientProvider, { client }, React.createElement(component.exports.default))))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(host.querySelector("tbody")?.textContent).toContain("partially captured")
    expect(host.querySelector("tbody")?.textContent).toContain("Payment incomplete")
    await act(async () => host.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(host.textContent?.match(/partially captured/g)).toHaveLength(2)
    expect(host.textContent?.match(/Payment incomplete/g)).toHaveLength(2)
  } finally {
    await act(async () => root.unmount())
    client.clear()
    host.remove()
  }
})
