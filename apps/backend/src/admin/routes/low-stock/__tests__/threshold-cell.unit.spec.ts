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
const setThreshold = jest.fn()
const toast = { success: jest.fn(), error: jest.fn() }
const element = (tag: string) => ({ children, isLoading: _loading, size: _size, variant: _variant, ...props }: any) => React.createElement(tag, props, children)

// Run the actual editor and its hooks, keeping unrelated page queries and
// browser primitives out of this focused unit test.
const page = readFileSync(join(__dirname, "../page.tsx"), "utf8")
const source = transformSync(page.slice(page.indexOf("const SOURCE:"), page.indexOf("const LowStockPage")), {
  jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" }, module: { type: "commonjs" },
}).code
const ThresholdCell = new Function("require", "useState", "useEffect", "Input", "Button", "Text", "setThreshold", "toast", `const exports = {}\n${source}\nreturn ThresholdCell`)(
  require, React.useState, React.useEffect, element("input"), element("button"), element("p"), setThreshold, toast
)

beforeEach(() => {
  jest.clearAllMocks()
  setThreshold.mockResolvedValue(undefined)
})

it("saves and clears only the product fallback while the effective variant override stays visible", async () => {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const onSaved = jest.fn()
  const row = { product_id: "prod_test", label: "Synthetic stock", unit: "unit", threshold: 10, threshold_source: "variant", product_threshold: 5 }
  const render = async (productThreshold: number | null) => act(async () => root.render(React.createElement(ThresholdCell, { row: { ...row, product_threshold: productThreshold }, onSaved })))
  const click = async (text: string) => {
    const button = [...host.querySelectorAll("button")].find((item) => item.textContent === text)!
    expect(button).toBeDefined()
    await act(async () => button.click())
  }
  try {
    await render(5)
    expect(host.textContent).toContain("Effective alert level: 10 unit")
    const input = host.querySelector("input")!
    expect(input.getAttribute("aria-label")).toContain("Product fallback")
    expect(input.value).toBe("5")
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, "20")
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }))
    })
    await click("Save")
    expect(setThreshold).toHaveBeenLastCalledWith({ product_id: "prod_test" }, 20)
    expect(toast.success).toHaveBeenLastCalledWith("Product fallback saved. Variant overrides still apply.")
    expect(onSaved).toHaveBeenCalledTimes(1)
    await render(20)
    expect(input.value).toBe("20")
    expect(host.textContent).toContain("Effective alert level: 10 unit")
    await click("Clear fallback")
    expect(setThreshold).toHaveBeenLastCalledWith({ product_id: "prod_test" }, null)
    expect(toast.success).toHaveBeenLastCalledWith("Product fallback cleared. Variant overrides still apply.")
    await render(null)
    expect(input.value).toBe("")
    expect(host.textContent).toContain("Effective alert level: 10 unit")
    expect([...host.querySelectorAll("button")].find((button) => button.textContent === "Save")!.disabled).toBe(true)
    expect(host.textContent).not.toContain("Clear fallback")
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
