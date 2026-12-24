import { loadPackLines } from "../load"

describe("packing list lines (audit F4)", () => {
  it("asks only for open, non-imported orders, whatever ids the caller sends", async () => {
    const seen: string[] = []
    await loadPackLines({ raw: async (sql: string) => (seen.push(sql), { rows: [] }), transaction: async () => { throw new Error("unused") } } as never, ["order_1"])
    const sql = seen[0]
    expect(sql).toMatch(/o\.status not in \('canceled', 'draft', 'archived'\)/)
    expect(sql).toMatch(/o\.is_draft_order = false/)
    expect(sql).toMatch(/legacy_order_number/)
  })
})
