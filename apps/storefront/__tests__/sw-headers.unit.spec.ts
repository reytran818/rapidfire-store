jest.mock("../check-env-variables", () => () => {})
const config = require("../next.config.js")

describe("service worker delivery", () => {
  it("serves /sw.js through the build-stamped route and never cacheable", async () => {
    const rewrites = await config.rewrites()
    expect(rewrites.beforeFiles).toContainEqual({ source: "/sw.js", destination: "/api/sw" })
    const rules = await config.headers()
    const sw = rules.filter((r: any) => r.source === "/sw.js")
    expect(sw.length).toBe(1)
    const cc = sw[0].headers.find((h: any) => h.key === "Cache-Control").value
    expect(cc).toMatch(/no-cache/)
    expect(cc).toMatch(/no-store/)
  })
  it("stamps every response with the build id", async () => {
    const rules = await config.headers()
    const stamp = rules.find((r: any) => r.source === "/:path*" && r.headers.some((h: any) => h.key === "X-RF-Build"))
    expect(stamp).toBeDefined()
    expect(stamp.headers[0].value).toBeTruthy()
  })
})
