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
const request = jest.fn(async (_path: string, _input: any) => ({ result: { message: "Tracking added" } }))
const invalidateQueries = jest.fn()
let fulfillments: any[] = []
let canFulfil = true
const element = (tag: string) => ({ children, isLoading: _loading, size: _size, weight: _weight, variant: _variant, color: _color, level: _level, ...props }: any) => React.createElement(tag, props, children)
const Select = Object.assign(({ children, value, onValueChange }: any) => React.createElement("select", { value, onChange: (event: any) => onValueChange(event.target.value) }, children), {
  Trigger: () => null, Value: () => null, Content: ({ children }: any) => children, Item: element("option"),
})
const ui = { Alert: element("div"), Badge: element("span"), Button: element("button"), Container: element("div"), Heading: element("h2"), Input: element("input"), Text: element("p"), Select, toast: { success: jest.fn(), error: jest.fn() } }
const component = { exports: {} as any }
const source = transformSync(readFileSync(join(__dirname, "../order-tracking.tsx"), "utf8"), {
  jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" }, module: { type: "commonjs" },
}).code
new Function("require", "module", "exports", source)((id: string) => {
  if (id === "@medusajs/ui") return ui
  if (id === "@medusajs/admin-sdk") return { defineWidgetConfig: (value: any) => value }
  if (id === "../lib/staff-api") return { staffRequest: request, useStaffMe: () => ({ can: () => canFulfil }), when: () => "recorded date" }
  if (id === "@tanstack/react-query") return {
    useQueryClient: () => ({ invalidateQueries }),
    useQuery: () => ({ data: { carriers: [], fulfillments } }),
    useMutation: (options: any) => ({ isPending: false, mutate: async (value: string) => options.onSuccess(await options.mutationFn(value)) }),
  }
  return require(id)
}, component, component.exports)

const shipped = { id: "ful_shipped", shipped_at: "2026-01-01", canceled_at: null, open: false, item_count: 2, tracking: [] }
const open = { ...shipped, id: "ful_open", shipped_at: null, open: true }

async function mounted(run: (host: HTMLDivElement) => Promise<void>) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(React.createElement(component.exports.default, { data: { id: "order_fixture" } })))
    await run(host)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
}
async function enterNumber(host: HTMLDivElement) {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Tracking number"]')!
  expect(input).not.toBeNull()
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, "TRACK123")
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }))
  })
}
async function submit(host: HTMLDivElement) {
  const button = host.querySelector("button")!
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
  return JSON.parse(request.mock.calls.at(-1)![1].body)
}
beforeEach(() => {
  request.mockClear()
  canFulfil = true
})

it.each([false, true])("adds tracking to an already-shipped order with explicit resend=%s", async (resend) => {
  fulfillments = [shipped]
  await mounted(async (host) => {
    expect(host.textContent).toContain("Add tracking")
    expect(host.textContent).not.toContain("Mark shipped with tracking")
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(checkbox.checked).toBe(false)
    expect(checkbox.parentElement!.textContent).toContain("Resend shipped email")
    if (resend) await act(async () => checkbox.click())
    await enterNumber(host)
    expect(await submit(host)).toMatchObject({ fulfillment_id: "ful_shipped", tracking_number: "TRACK123", resend_email: resend })
  })
})

it("offers open and shipped fulfillments, preserves original shipment numbers and excludes canceled ones", async () => {
  fulfillments = [{ ...shipped, id: "ful_canceled", canceled_at: "2026-01-02" }, open, shipped]
  await mounted(async (host) => {
    const select = host.querySelector("select")!
    expect([...select.options].map((option) => option.value)).toEqual(["ful_open", "ful_shipped"])
    expect(select.options[0].textContent).toContain("Shipment 2")
    expect(select.options[1].textContent).toContain("Shipment 3")
    await enterNumber(host)
    expect(await submit(host)).toMatchObject({ fulfillment_id: "ful_open", notify_customer: true, resend_email: false })
    await act(async () => {
      select.value = "ful_shipped"
      select.dispatchEvent(new dom.window.Event("change", { bubbles: true }))
    })
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false)
    await enterNumber(host)
    expect(await submit(host)).toMatchObject({ fulfillment_id: "ful_shipped", resend_email: false })
  })
})

it("keeps shipment mutation disabled without orders.fulfil", async () => {
  fulfillments = [shipped]
  canFulfil = false
  await mounted(async (host) => {
    await enterNumber(host)
    expect(host.querySelector("button")!.disabled).toBe(true)
    expect(request).not.toHaveBeenCalled()
  })
})
