import { loadPaidCheckTotal, loadPaidCheckTotals } from "../lib/fulfillment-guard"

const container = (raw: jest.Mock) => ({ resolve: () => ({ raw }) }) as never

describe("loadPaidCheckTotals", () => {
  it("reads every total in one query and maps unknown orders to null", async () => {
    const raw = jest.fn(async (..._a: unknown[]) => ({ rows: [{ order_id: "a", total: "0" }] }))
    const totals = await loadPaidCheckTotals(container(raw), ["a", "b"])
    expect(raw).toHaveBeenCalledTimes(1)
    expect(raw.mock.calls[0][0]).toContain("any(?::text[])")
    expect(raw.mock.calls[0][0]).toContain("original_order_total")
    // knex expands a raw JS array bound to ? into ?, ?; the list must be ONE postgres array literal
    expect(raw.mock.calls[0][1]).toEqual(['{"a","b"}'])
    expect(totals.get("a")).toBe("0")
    expect(totals.get("b")).toBeNull()
  })
  it("returns null totals when the read fails and does not query for no ids", async () => {
    const raw = jest.fn(async (..._a: unknown[]) => {
      throw new Error("down")
    })
    expect((await loadPaidCheckTotals(container(raw), ["a"])).get("a")).toBeNull()
    const error = jest.fn()
    const logged = { resolve: (key: string) => (key === "logger" ? { error } : { raw }) } as never
    await loadPaidCheckTotals(logged, ["a"])
    expect(error).toHaveBeenCalledTimes(1)
    expect(String(error.mock.calls[0][0])).toContain("down")
    const none = jest.fn()
    expect((await loadPaidCheckTotals(container(none), [])).size).toBe(0)
    expect(none).not.toHaveBeenCalled()
  })
})

describe("loadPaidCheckTotal", () => {
  it("logs a failed read and answers null", async () => {
    const error = jest.fn()
    const raw = jest.fn(async () => {
      throw new Error("boom")
    })
    const c = { resolve: (key: string) => (key === "logger" ? { error } : { raw }) } as never
    expect(await loadPaidCheckTotal(c, "a")).toBeNull()
    expect(error).toHaveBeenCalledTimes(1)
  })
})
