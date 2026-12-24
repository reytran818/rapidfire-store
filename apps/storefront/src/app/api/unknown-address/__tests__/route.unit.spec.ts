import { JSDOM } from "jsdom"
import { UNKNOWN_SLUG_CACHE_CONTROL } from "@lib/catalog/slug-gate"

import { GET } from "../route"

describe("GET /api/unknown-address", () => {
  it("answers a real 404 that no cache may keep", async () => {
    const res = GET()
    expect(res.status).toBe(404)
    expect(res.headers.get("cache-control")).toBe(UNKNOWN_SLUG_CACHE_CONTROL)
    expect(UNKNOWN_SLUG_CACHE_CONTROL).toMatch(/^private, .*no-store/)
    expect(res.headers.get("x-robots-tag")).toBe("noindex")
    expect(res.headers.get("set-cookie")).toBeNull()
    const body = await res.text()
    expect(body).toContain("We could not find that page")
  })

  it.each([
    [null, "light", "#FFFFFF", undefined],
    ["light", "light", "#FFFFFF", undefined],
    ["dark", "dark", "#000000", "dark"],
  ])("paints the standalone 404 for stored theme %s", async (saved, scheme, color, theme) => {
    const response = GET()
    expect(response.status).toBe(404)
    expect(response.headers.get("cache-control")).toContain("no-store")
    const { window } = new JSDOM(await response.text(), {
      url: "https://example.com/us/categories/unknown",
      runScripts: "dangerously",
      beforeParse(window) {
        if (saved) window.localStorage.setItem("rf_theme", saved)
      },
    })
    try {
      const { document } = window
      expect(document.documentElement.dataset.theme).toBe(theme)
      expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content).toBe(color)
      expect(document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content).toBe(scheme)
      expect(window.getComputedStyle(document.documentElement).getPropertyValue("color-scheme")).toBe(scheme)
    } finally {
      window.close()
    }
  })
})
