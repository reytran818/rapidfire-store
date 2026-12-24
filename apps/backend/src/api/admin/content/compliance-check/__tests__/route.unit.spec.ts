import { POST } from "../route"
import { loadContentFeed } from "../../../../../lib/content-feed/load"

jest.mock("../../../../../lib/content-feed/load", () => ({ loadContentFeed: jest.fn() }))

const call = async (body: unknown) => {
  const json = jest.fn()
  await POST({ body, scope: {} } as never, { json } as never)
  return json.mock.calls[0][0].screening
}

describe("POST /admin/content/compliance-check", () => {
  beforeEach(() => (loadContentFeed as jest.Mock).mockReset())

  it("screens text with no product and never reads the catalog", async () => {
    const screening = await call({ text: "Helps with sleep" })
    expect(screening.blocked).toBe(true)
    expect(loadContentFeed).not.toHaveBeenCalled()
  })

  it("blocks a newness claim for a product with no proven new_since", async () => {
    ;(loadContentFeed as jest.Mock).mockResolvedValue({ items: [{ brand: "Acme", categories: ["Flower"], title: "Blue Dream", new_since: null }] })
    const screening = await call({ text: "Just dropped: Blue Dream from Acme", product_id: "prod_1" })
    expect(screening.violations.map((v: { rule: string; severity: string }) => `${v.severity}:${v.rule}`)).toContain("block:newness_claim")
  })

  it("answers 404 for a product that is not published", async () => {
    ;(loadContentFeed as jest.Mock).mockResolvedValue({ items: [] })
    await expect(POST({ body: { text: "hi", product_id: "prod_x" }, scope: {} } as never, { json: jest.fn() } as never)).rejects.toThrow("not found")
  })

  it("refuses an empty, oversized or unknown-field body", async () => {
    await expect(call({ text: "" })).rejects.toThrow()
    await expect(call({ text: "a".repeat(2001) })).rejects.toThrow()
    await expect(call({ text: "ok", write: true })).rejects.toThrow()
  })

  it("blocks every post for a new product that is out of stock", async () => {
    const recent = new Date(Date.now() - 2 * 86400000).toISOString()
    ;(loadContentFeed as jest.Mock).mockResolvedValue({ items: [{ brand: null, categories: [], title: "Blue Dream", new_since: recent, in_stock: false }] })
    const screening = await call({ text: "Our newest drop", product_id: "prod_1" })
    expect(screening.violations.map((v: { rule: string; severity: string }) => `${v.severity}:${v.rule}`)).toContain("block:availability_claim")
    ;(loadContentFeed as jest.Mock).mockResolvedValue({ items: [{ brand: null, categories: [], title: "Blue Dream", new_since: recent, in_stock: true }] })
    expect((await call({ text: "Our newest drop", product_id: "prod_1" })).blocked).toBe(false)
  })
})
