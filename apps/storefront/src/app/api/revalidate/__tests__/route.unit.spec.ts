/** @jest-environment node */
const order: string[] = []
const clearCatalogIndexMemo = jest.fn(() => void order.push("clear"))
jest.mock("@lib/data/catalog-memo", () => ({ clearCatalogIndexMemo: () => clearCatalogIndexMemo() }))
jest.mock("@lib/data/catalog-change-clock", () => ({ noteCatalogChange: () => void order.push("note") }))
jest.mock("next/cache", () => ({
  revalidateTag: () => void order.push("tag"),
  revalidatePath: () => void order.push("path"),
}))
jest.mock("@lib/revalidation/catalog", () => ({ catalogPlan: () => ({ tags: ["catalog:list"], paths: ["/us/store"] }), isShopSettingsOnly: () => false }))
jest.mock("@lib/revalidation/cloudflare", () => ({ createCloudflarePurge: () => ({}) }))
jest.mock("@lib/revalidation/edge", () => ({
  purgeCatalogEdge: async () => {
    order.push("purge")
    return false
  },
}))
jest.mock("@lib/revalidation/request", () => ({
  createRateLimit: () => () => true,
  readChange: async () => ({}),
  validSecret: () => true,
}))

import { POST } from "../route"

describe("POST /api/revalidate", () => {
  it("drops the listing API's in-process index before it expires tags or purges the edge", async () => {
    process.env.REVALIDATE_SECRET = "s".repeat(40)
    const res = await POST(new Request("http://localhost/api/revalidate", { method: "POST", headers: { "x-revalidate-secret": "x" }, body: "{}" }))
    expect(res.status).toBe(200)
    expect(clearCatalogIndexMemo).toHaveBeenCalledTimes(1)
    expect(order[0]).toBe("clear")
    expect(order.indexOf("clear")).toBeLessThan(order.indexOf("tag"))
    expect(order.indexOf("clear")).toBeLessThan(order.indexOf("purge"))
    // Review speed-catalog-pages-fix1 finding 2: the change is noted before any tag expires.
    expect(order.indexOf("note")).toBeGreaterThanOrEqual(0)
    expect(order.indexOf("note")).toBeLessThan(order.indexOf("tag"))
  })
})
