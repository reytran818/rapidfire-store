import { readFileSync } from "node:fs"
import { join } from "node:path"
import { transformSync } from "@swc/core"
import { setRowWarnings } from "../../../../lib/inventory/restock/service"

const React = require("react")
const { JSDOM } = require("jsdom")
const dom = new JSDOM("<!doctype html><html><body></body></html>")
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator })
const { createRoot } = require("react-dom/client")
const { act } = React

// Exercise the real TSX component in the unit gate without changing the app's
// Jest transform or loading Radix browser primitives into the Node environment.
const component = { exports: {} as any }
const api = { previewRestock: jest.fn(), applyRestock: jest.fn(), rollbackRestock: jest.fn() }
const element = (tag: string) => ({ children, isLoading: _loading, size: _size, weight: _weight, variant: _variant, ...props }: any) => React.createElement(tag, props, children)
const Select = Object.assign(({ children, value, onValueChange, disabled }: any) => React.createElement("select", { value, disabled, onChange: (event: any) => onValueChange(event.target.value) }, children), {
  Trigger: () => null, Value: () => null, Content: ({ children }: any) => children, Item: element("option"),
})
const ui = { Button: element("button"), Input: element("input"), Label: element("label"), Text: element("p"), Alert: ({ children }: any) => React.createElement("div", { role: "alert" }, children), Select, toast: { success: jest.fn(), error: jest.fn() } }
const source = transformSync(readFileSync(join(__dirname, "../stock-action.tsx"), "utf8"), {
  jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" }, module: { type: "commonjs" },
}).code
new Function("require", "module", "exports", source)((id: string) => {
  if (id === "@medusajs/ui") return ui
  if (id === "../../lib/inventory-api") return api
  if (id === "../../../lib/inventory/weight") return require("../../../../lib/inventory/weight")
  if (id === "../../../lib/inventory/restock/removal") return require("../../../../lib/inventory/restock/removal")
  if (id === "../../../lib/costing/micro") return require("../../../../lib/costing/micro")
  return require(id)
}, component, component.exports)
const { StockAction } = component.exports

it.each(["half_gram", null])("keeps every Apply warning visible after stock confirmation, unit=%s", async (stockUnit) => {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const onSaved = jest.fn()
  const before = stockUnit ? 1200 : 600
  const live = stockUnit ? 1193 : 593
  const after = stockUnit ? 1000 : 500
  const warning = setRowWarnings([{ row: 2, before }], [{ row: 2, status: "ok", sku: "pool", before: live, after, stock_unit: stockUnit as "half_gram" | undefined, input: { mode: "set" } }])[0]
  api.previewRestock.mockResolvedValue({ import_id: "preview", counts: { ok: 1 }, rows: [{ row: 2, status: "ok", before, after, errors: [], warnings: [] }] })
  api.applyRestock.mockResolvedValue({ applied: 1, skipped: [], warnings: [warning, { row: 3, sku: "other-pool", message: "Another exact count overwrote changed stock." }] })
  api.rollbackRestock.mockResolvedValue({ conflicts: [] })
  const click = async (text: string) => {
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent === text)!
    expect(button).toBeDefined()
    await act(async () => button.click())
  }
  try {
    await act(async () => root.render(React.createElement(StockAction, { item: { inventory_item_id: "pool", sku: "pool", stock_unit: stockUnit, available: before / (stockUnit ? 2 : 1) }, onSaved })))
    await click("Receive stock")
    const mode = [...host.querySelectorAll("select")].find((select) => select.value === "add")!
    await act(async () => { mode.value = "set"; mode.dispatchEvent(new dom.window.Event("change", { bubbles: true })) })
    const amount = host.querySelector("input")!
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(amount, "500")
      amount.dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    })
    await click("Preview stock change")
    expect(api.previewRestock).toHaveBeenLastCalledWith(expect.anything(), "set")
    await click("Confirm stock change")
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(host.textContent).not.toContain("Before:")
    expect([...host.querySelectorAll("[role=alert]")].map((a) => a.textContent)).toEqual(expect.arrayContaining([expect.stringContaining(warning.message), expect.stringContaining("Another exact count")]))
    // Opening or canceling another draft must not erase the last Apply result.
    await click("Receive stock")
    await click("Cancel")
    expect(host.textContent).toContain(warning.message)
    await click("Undo last stock change")
    expect(host.textContent).not.toContain(warning.message)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
