import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"

jest.mock("../check-env-variables", () => () => {})
const config = require("../next.config.js")

// The brand page's round mark loads /brand-logos/* directly (no optimiser), so the files carry their own long cache.
// Safe only because every URL is versioned (src/lib/brand-logos.ts, tested in brand-logos.unit.spec.ts).
describe("brand logo files", () => {
  it("are cached for a year as immutable, the copies in brand-logos/avatar included", async () => {
    const rules = await config.headers()
    const logos = rules.filter((rule: any) => rule.source === "/brand-logos/:path*")
    expect(logos).toHaveLength(1)
    expect(logos[0].headers).toEqual([{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }])
    // No later rule names these files and overrides the header.
    const later = rules.slice(rules.indexOf(logos[0]) + 1)
    for (const rule of later) {
      if (rule.headers.some((h: any) => h.key === "Cache-Control")) expect(rule.source).not.toMatch(/brand-logos|^\/:path\*$/)
    }
  })

  it("are kept on the device by the service worker, cache first", async () => {
    const listeners: Record<string, (event: any) => void> = {}
    const opened: string[] = []
    const cache = { match: jest.fn(async () => undefined), put: jest.fn(), keys: async () => [], delete: jest.fn() }
    runInNewContext(readFileSync(resolve(__dirname, "../public/sw.js"), "utf8"), {
      URL,
      self: {
        location: { href: "https://example.com/sw.js", origin: "https://example.com" },
        addEventListener: (name: string, listener: (event: unknown) => void) => { listeners[name] = listener },
      },
      caches: { open: async (name: string) => { opened.push(name); return cache } },
      fetch: jest.fn(async () => ({ ok: true, status: 200, redirected: false, headers: new Headers(), clone() { return this } })),
    })
    for (const url of ["https://example.com/brand-logos/kiva.webp?v=1", "https://example.com/brand-logos/avatar/devour.webp?v=1"]) {
      const respondWith = jest.fn()
      listeners.fetch({ request: { method: "GET", url, headers: new Headers(), destination: "image" }, respondWith })
      expect(respondWith).toHaveBeenCalledTimes(1)
      await respondWith.mock.calls[0][0]
    }
    expect(opened.every((name) => name.startsWith("rf-shell-"))).toBe(true)
    expect(opened.length).toBeGreaterThan(0)
  })
})
