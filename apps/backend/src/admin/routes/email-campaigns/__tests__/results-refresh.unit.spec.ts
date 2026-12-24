import { readFileSync } from "node:fs"
import { join } from "node:path"
import { transformSync } from "@swc/core"

const React = require("react")
const { JSDOM } = require("jsdom")
const dom = new JSDOM("<!doctype html><html><body></body></html>")
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator })
const { createRoot } = require("react-dom/client")
const { act } = React
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query")

// Keep the real page, results panel and query cache. Only network calls and UI
// primitives are replaced, so no email provider or database can be reached.
const element = (tag: string) => ({ children, isLoading: _loading, size: _size, weight: _weight, variant: _variant, ...props }: any) => React.createElement(tag, props, children)
const ui = Object.fromEntries(["Alert", "Badge", "Container", "Heading", "Text"].map((name) => [name, element("div")])) as any
Object.assign(ui, {
  Button: element("button"), Input: element("input"), Textarea: element("textarea"), Label: element("label"),
  Switch: () => null, Checkbox: () => null,
  Table: Object.assign(element("table"), { Header: element("thead"), Body: element("tbody"), Row: element("tr"), HeaderCell: element("th"), Cell: element("td") }),
  toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() }, usePrompt: () => async () => true,
})
const api = {
  getCampaignSummary: async () => ({ enabled: true, audience: 2, provider: "local", sends_real_email: false, blockers: [], test_addresses: 0 }),
  previewCampaign: async () => ({ campaign_id: "campaign_example", sendable: true, screening: { flagged: false, blocked: false, violations: [] }, subject: "Store news", html: "<p>Store news</p>", text: "Store news", already_sent: 0 }),
  sendCampaignBatch: jest.fn(), saveSettings: jest.fn(), testCampaign: jest.fn(),
}
function loadComponent(path: string, overrides: Record<string, any> = {}) {
  const component = { exports: {} as any }
  const source = transformSync(readFileSync(join(__dirname, path), "utf8"), {
    jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" }, module: { type: "commonjs" },
  }).code
  new Function("require", "module", "exports", source)((id: string) => {
    if (id === "@medusajs/ui") return ui
    return overrides[id] ?? require(id)
  }, component, component.exports)
  return component.exports
}
const panel = loadComponent("../../../lib/lifecycle-results.tsx")
const Page = loadComponent("../page.tsx", {
  "../../lib/staff-api": { useStaffMe: () => ({ data: { permissions: ["email.send"] } }) },
  "../../lib/lifecycle-results": panel,
  "../../lib/email-api": api,
  "@medusajs/admin-sdk": { defineRouteConfig: (config: unknown) => config },
  "@medusajs/icons": { Newspaper: () => null },
}).default

it.each(["complete", "manual stop", "failure stop", "partial error", "first batch error"])("refreshes all campaign result windows after %s", async (outcome) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const originalFetch = globalThis.fetch
  let attempts = 0
  globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ definition: "Successful recipients", campaigns: attempts ? [{ campaign_id: "campaign_example", sent: outcome.includes("error") ? 0 : 1, failed: outcome.includes("error") ? 1 : 0, pending: 0, orders: 0 }] : [] }) })) as any
  const batch = { campaign_id: "campaign_example", processed: 1, sent: 1, failed: 0, skipped: {}, done: outcome === "complete", next_cursor: "next", ...(outcome === "failure stop" ? { stopped: "too_many_failures" } : {}) }
  let release: (value: unknown) => void = () => {}
  api.sendCampaignBatch.mockReset().mockImplementation(async () => {
    attempts++
    if (outcome === "manual stop") return new Promise((resolve) => { release = resolve })
    if (outcome === "first batch error" || (outcome === "partial error" && attempts === 2)) throw new Error("Batch failed")
    return batch
  })
  const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) }) }
  const click = async (label: string) => {
    const button = [...host.querySelectorAll("button")].find((item) => item.textContent === label)!
    expect(button).toBeDefined()
    expect(button.disabled).toBe(false)
    await act(async () => button.click())
    await flush()
  }
  try {
    // An inactive cached window must also be invalidated, even when another is open.
    client.setQueryData(["campaign-results", 30], { campaigns: [] })
    await act(async () => root.render(React.createElement(QueryClientProvider, { client }, React.createElement(Page))))
    await flush()
    expect(host.textContent).toContain("No campaign sends recorded.")
    await click("Check and preview")
    await click("Send to 2 people")
    if (outcome === "manual stop") {
      await click("Stop after this batch")
      await act(async () => release(batch))
      await flush()
    }
    expect(host.textContent).toContain("campaign_example")
    expect(host.textContent).not.toContain("No campaign sends recorded.")
    expect(client.getQueryState(["campaign-results", 30]).isInvalidated).toBe(true)
    expect(attempts).toBe(outcome === "partial error" ? 2 : 1)
  } finally {
    await act(async () => root.unmount())
    client.clear()
    globalThis.fetch = originalFetch
    host.remove()
  }
})
