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

// While the matching key is not set on the server the order widget used to show a red error on EVERY order. Now it is
// one quiet line for the people who can set it up, and nothing for anyone else. The real widget is kept; only the
// network call and the UI primitives are replaced.

const element = (tag: string) => ({ children, isLoading: _l, size: _s, weight: _w, variant: _v, level: _lv, asChild: _a, color: _c, ...props }: any) => React.createElement(tag, props, children)
const ui = Object.fromEntries(["Alert", "Badge", "Container", "Heading", "Text", "Button", "Input", "Label"].map((name) => [name, element("div")])) as any
Object.assign(ui, {
  Select: Object.assign(element("div"), { Trigger: element("div"), Value: element("div"), Content: element("div"), Item: element("div") }),
  toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn() },
})
const request = jest.fn()
const realApi = require("../../lib/shipping-accounts-api")
const api = { ...realApi, shippingRequest: (...a: unknown[]) => request(...a) }
let permissions: string[] = []

function loadFile(path: string, overrides: Record<string, any> = {}) {
  const component = { exports: {} as any }
  const source = transformSync(readFileSync(join(__dirname, path), "utf8"), {
    jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" }, module: { type: "commonjs" },
  }).code
  new Function("require", "module", "exports", source)((id: string) => {
    if (id === "@medusajs/ui") return ui
    if (id === "react-router-dom") return { Link: ({ to, children }: any) => React.createElement("a", { href: to }, children) }
    return overrides[id] ?? require(id)
  }, component, component.exports)
  return component.exports
}

function load() {
  const parts = loadFile("../../components/shipping-accounts/parts.tsx", { "../../lib/shipping-accounts-api": api, "../../lib/refusal": require("../../lib/refusal") })
  return loadFile("../order-shipping-account.tsx", {
    "@medusajs/admin-sdk": { defineWidgetConfig: (config: unknown) => config },
    "../lib/staff-api": { useStaffMe: () => ({ can: (p: string) => permissions.includes(p) }) },
    "../lib/shipping-accounts-api": api,
    "../components/shipping-accounts/parts": parts,
  }).default
}

const MATCHING_OFF = {
  order: { id: "order_1", display_id: 1, customer_id: null, has_account: false },
  current: null, history: [], suggestion: null,
  matching: { enabled: false, message: "Customer matching is off: set SHIPPING_ACCOUNTS_MATCH_KEY on the server." },
  matched_customers: [], accounts: [], rules: { min_reason: 8, default_rule: "" },
}

async function mount(data: unknown) {
  request.mockResolvedValue(data)
  const Widget = load()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(React.createElement(QueryClientProvider, { client }, React.createElement(Widget, { data: { id: "order_1" } }))))
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  return container
}

describe("Shipping account widget while shipping accounts are not set up", () => {
  it("shows one quiet line, no error, to a person who can set it up", async () => {
    permissions = ["settings.edit", "orders.fulfil"]
    const c = await mount(MATCHING_OFF)
    expect(c.textContent).toContain("Shipping accounts are not set up yet.")
    expect(c.textContent).not.toContain("SHIPPING_ACCOUNTS_MATCH_KEY")
    expect(c.querySelector("[variant=error]")).toBeNull()
  })

  it("shows nothing at all to anyone else", async () => {
    permissions = ["orders.fulfil"]
    const c = await mount(MATCHING_OFF)
    expect(c.textContent).toBe("")
  })

  it("still shows an account that is already assigned to anyone", async () => {
    permissions = []
    const c = await mount({ ...MATCHING_OFF, current: { account_id: "a", account: { id: "a", title: "Main", carrier: "UPS", status: "active" } } })
    expect(c.textContent).toContain("Current:")
    expect(c.textContent).not.toContain("not set up")
  })
})
