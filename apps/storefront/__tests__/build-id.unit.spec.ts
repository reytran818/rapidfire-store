jest.mock("../check-env-variables", () => () => {})
const { resolveBuildId } = require("../build-id")

describe("build id", () => {
  it("is the same on every evaluation of the config", () => {
    const env: Record<string, string> = {}
    const first = resolveBuildId(env)
    expect(first).toBeTruthy()
    expect(resolveBuildId(env)).toBe(first)
  })
  it("prefers RF_BUILD_ID", () => {
    expect(resolveBuildId({ RF_BUILD_ID: "rel-7" })).toBe("rel-7")
  })
  it("header value, baked worker id and build id agree", async () => {
    jest.resetModules()
    const config = require("../next.config.js")
    const rules = await config.headers()
    const stamp = rules.find((r: any) => r.headers.some((h: any) => h.key === "X-RF-Build"))
    const header = stamp.headers.find((h: any) => h.key === "X-RF-Build").value
    expect(config.env.NEXT_PUBLIC_BUILD_ID).toBe(header)
    expect(await config.generateBuildId()).toBe(header)
    jest.resetModules()
    expect(require("../next.config.js").env.NEXT_PUBLIC_BUILD_ID).toBe(header)
  })
})
