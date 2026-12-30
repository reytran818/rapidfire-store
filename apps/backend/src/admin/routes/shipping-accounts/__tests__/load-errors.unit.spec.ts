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

// Review shipping-accounts-6 finding 2: a failed read must show an error with a Retry action, never an all-clear.
// "No mixed customers" (and every other empty claim on the page) appears only after a successful empty read.
// The real page, parts and query cache are kept; only network calls and UI primitives are replaced.

const element = (tag: string) => ({ children, isLoading: _l, size: _s, weight: _w, variant: _v, level: _lv, asChild: _a, color: _c, defaultValue: _d, ...props }: any) => React.createElement(tag, props, children)
const ui = Object.fromEntries(["Alert", "Badge", "Container", "Heading", "Text"].map((name) => [name, element("div")])) as any
Object.assign(ui, {
  Button: element("button"), Input: element("input"), Textarea: element("textarea"), Label: element("label"),
  Select: Object.assign(element("div"), { Trigger: element("div"), Value: element("div"), Content: element("div"), Item: element("div") }),
  Table: Object.assign(element("table"), { Header: element("thead"), Body: element("tbody"), Row: element("tr"), HeaderCell: element("th"), Cell: element("td") }),
  Tabs: Object.assign(element("div"), { List: element("div"), Trigger: element("div"), Content: element("section") }),
  toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() },
})

const request = jest.fn()
const search = jest.fn()
const realApi = require("../../../lib/shipping-accounts-api")
const api = { ...realApi, shippingRequest: (...a: unknown[]) => request(...a), searchShippingPeople: (...a: unknown[]) => search(...a) }
const router = { Link: ({ to, children, ...p }: any) => React.createElement("a", { href: to, ...p }, children) }

function loadComponent(path: string, overrides: Record<string, any> = {}) {
  const component = { exports: {} as any }
  const source = transformSync(readFileSync(join(__dirname, path), "utf8"), {
    jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" }, module: { type: "commonjs" },
  }).code
  new Function("require", "module", "exports", source)((id: string) => {
    if (id === "@medusajs/ui") return ui
    if (id === "react-router-dom") return router
    return overrides[id] ?? require(id)
  }, component, component.exports)
  return component.exports
}
const parts = loadComponent("../../../components/shipping-accounts/parts.tsx", { "../../lib/shipping-accounts-api": api, "../../lib/refusal": require("../../../lib/refusal") })
const Page = loadComponent("../page.tsx", {
  "../../components/shipping-accounts/parts": parts,
  "../../lib/staff-api": { useStaffMe: () => ({ can: () => true }) },
  "../../lib/shipping-accounts-api": api,
  "@medusajs/admin-sdk": { defineRouteConfig: (config: unknown) => config },
}).default

const LIST = { accounts: [{ id: "shpacc_1", title: "Main", carrier: "UPS", status: "active", customer_count: 0, order_count: 0, mixed_count: 0 }], mixed_count: 0, people_count: 0, default_rule: "", links_pending: 0 }

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(React.createElement(QueryClientProvider, { client }, React.createElement(Page))))
  await settle()
  return { container, unmount: () => act(() => root.unmount()) }
}

const text = (c: HTMLElement) => c.textContent ?? ""
const retryButtons = (c: HTMLElement) => [...c.querySelectorAll("button")].filter((b) => b.textContent === "Retry")

describe("Shipping accounts page: failed reads", () => {
  beforeEach(() => {
    request.mockReset()
    search.mockReset()
  })

  it("a failed mixed-customers read shows an error and Retry, then the empty claim only after a successful read", async () => {
    let mixedFails = true
    request.mockImplementation(async (path: string) => {
      if (path === "/mixed") {
        if (mixedFails) throw new Error("Could not reach the server.")
        return { people: [] }
      }
      return LIST
    })
    const { container, unmount } = await mount()
    expect(text(container)).not.toMatch(/No mixed customers/)
    expect(text(container)).toMatch(/Could not load the mixed customers/)
    expect(retryButtons(container)).toHaveLength(1)
    mixedFails = false
    await act(async () => retryButtons(container)[0].click())
    await settle()
    expect(text(container)).toMatch(/No mixed customers\. Every customer ships on one account\./)
    expect(retryButtons(container)).toHaveLength(0)
    await unmount()
  })

  it("a failed accounts read shows an error and Retry, never an empty accounts table or a zero links-pending state", async () => {
    request.mockImplementation(async (path: string) => {
      if (path === "") throw new Error("Something went wrong (500).")
      return { people: [] }
    })
    const { container, unmount } = await mount()
    expect(text(container)).toMatch(/Could not load the shipping accounts/)
    expect(container.querySelector("table thead th")?.textContent).not.toBe("Title")
    expect(text(container)).not.toMatch(/No shipping accounts yet/)
    expect(retryButtons(container).length).toBeGreaterThanOrEqual(1)
    await unmount()
  })

  it("a failed search shows an error and Retry, never 'No shipped orders match'", async () => {
    request.mockImplementation(async (path: string) => (path === "/mixed" ? { people: [] } : LIST))
    search.mockRejectedValue(new Error("Something went wrong (500)."))
    const { container, unmount } = await mount()
    const input = container.querySelector("#shipping-search") as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!
      setter.call(input, "1042")
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    })
    await act(async () => (container.querySelector("form") as HTMLFormElement).dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })))
    await settle()
    expect(search).toHaveBeenCalled()
    expect(text(container)).not.toMatch(/No shipped orders match/)
    expect(text(container)).toMatch(/Could not load the search results/)
    expect(retryButtons(container)).toHaveLength(1)
    await unmount()
  })
})
