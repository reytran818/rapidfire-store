import { readFileSync } from "node:fs"
import { join } from "node:path"
import { transformSync } from "@swc/core"
import { isRefusal } from "../refusal"
import { ApiError } from "../inventory-api"

const React = require("react")
const { renderToStaticMarkup } = require("react-dom/server")

// A 403 is "your role may not do this": the shared error boxes must not offer to try again.
const element = (tag: string) => ({ children, isLoading: _l, size: _s, weight: _w, variant: _v, level: _lv, asChild: _a, color: _c, leading: _ld, ...props }: any) => React.createElement(tag, props, children)
const ui = Object.fromEntries(["Alert", "Badge", "Container", "Heading", "Text", "Button", "Input", "Label", "Textarea"].map((n) => [n, element(n === "Button" ? "button" : "div")])) as any
Object.assign(ui, { Select: Object.assign(element("div"), { Trigger: element("div"), Value: element("div"), Content: element("div"), Item: element("div") }), toast: {} })

function load(path: string, overrides: Record<string, any> = {}) {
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

describe("isRefusal", () => {
  it("is true only for a 403", () => {
    expect(isRefusal(new ApiError("No", 403))).toBe(true)
    expect(isRefusal(new ApiError("Boom", 500))).toBe(false)
    expect(isRefusal(new ApiError("Gone", 401))).toBe(false)
    expect(isRefusal(new Error("x"))).toBe(false)
    expect(isRefusal(null)).toBe(false)
  })
})

describe("shared error boxes", () => {
  const parts = load("../../components/shipping-accounts/parts.tsx", { "../../lib/shipping-accounts-api": require("../shipping-accounts-api") })
  it("LoadError offers Retry for a failure and not for a refusal", () => {
    const html = (error: unknown) => renderToStaticMarkup(React.createElement(parts.LoadError, { what: "the list", error, onRetry: () => undefined }))
    expect(html(new ApiError("Server broke", 500))).toContain("Retry")
    const refused = html(new ApiError("Your role cannot see this.", 403))
    expect(refused).not.toContain("Retry")
    expect(refused).toContain("Your role cannot see this.")
  })

  it("a Today tile offers Try again with a retry action and says so plainly without one", () => {
    const { TodayTile } = load("../../components/nav/today-parts.tsx")
    const base = { label: "Low stock", path: "/low-stock", tone: "neutral", value: 0, detail: "", state: "error" }
    expect(renderToStaticMarkup(React.createElement(TodayTile, { ...base, onRetry: () => undefined }))).toContain("Try again")
    const refused = renderToStaticMarkup(React.createElement(TodayTile, base))
    expect(refused).not.toContain("Try again")
    expect(refused).toContain("Your role cannot see this number.")
  })

  it("the admin request helpers keep the status of a refusal", async () => {
    const fetchMock = jest.fn(async () => ({ ok: false, status: 403, json: async () => ({ message: "Your role cannot do this." }) }))
    ;(globalThis as any).fetch = fetchMock
    const { shippingRequest } = require("../shipping-accounts-api")
    const error = await shippingRequest("/accounts").catch((e: unknown) => e)
    expect(isRefusal(error)).toBe(true)
    expect((error as Error).message).toBe("Your role cannot do this.")
    const { getShopSettings } = require("../shop-settings-api")
    expect(isRefusal(await getShopSettings().catch((e: unknown) => e))).toBe(true)
  })
})
