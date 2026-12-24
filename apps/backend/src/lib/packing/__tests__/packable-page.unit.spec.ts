import { loadPackableOrders } from "../load"

describe("loadPackableOrders paging", () => {
  it("asks the database for one page and the total count, with no hidden cap", async () => {
    const raw = jest.fn(async (_sql: string, _bindings: unknown[]) => ({
      rows: [
        { id: "order_1", display_id: 7, custom_display_id: null, created_at: "2026-01-01T00:00:00Z", status: "pending", units_to_pack: 2, provider_id: "pp_system_default", total: 20, total_count: 240, payments: [] },
      ],
    }))
    const page = await loadPackableOrders({ raw } as never, { limit: 25, offset: 50 })
    const [sql, bindings] = raw.mock.calls[0]
    expect(sql).toMatch(/limit \?\s+offset \?/)
    expect(sql).toMatch(/count\(\*\) over \(\)/)
    expect(sql).not.toMatch(/limit 500|\[500\]/)
    expect(bindings).toEqual([25, 50])
    expect(page.count).toBe(240)
    expect(page.orders[0]).toMatchObject({ id: "order_1", number: "7", paid: false })
  })

  it("reports zero when nothing is left to pack", async () => {
    const raw = jest.fn(async () => ({ rows: [] }))
    await expect(loadPackableOrders({ raw } as never, { limit: 25, offset: 0 })).resolves.toEqual({ orders: [], count: 0 })
  })

  it("paidOnly filters inside the query, so count and page describe paid orders only", async () => {
    const raw = jest.fn(async (_sql: string, _bindings: unknown[]) => ({ rows: [] }))
    await loadPackableOrders({ raw } as never, { limit: 50, offset: 0, paidOnly: true })
    await loadPackableOrders({ raw } as never, { limit: 50, offset: 0 })
    expect(raw.mock.calls[0][0]).not.toMatch(/status = 'completed'/)
    expect(raw.mock.calls[0][0]).toMatch(/p2\.captured_at is not null/)
    expect(raw.mock.calls[0][0]).toMatch(/original_order_total/)
    expect(raw.mock.calls[1][0]).not.toMatch(/p2\./)
    expect(raw.mock.calls[0][1]).toEqual([50, 0])
  })

  it("returns when the payment completed, for ageing paid orders", async () => {
    const raw = jest.fn(async () => ({
      rows: [{ id: "o", display_id: 1, custom_display_id: null, created_at: "2026-01-01T00:00:00Z", paid_at: "2026-01-04T00:00:00Z", units_to_pack: 1, paid: true, total: 1 }],
    }))
    const page = await loadPackableOrders({ raw } as never, { limit: 5, offset: 0 })
    expect(page.orders[0].paid_at).toBe("2026-01-04T00:00:00.000Z")
  })
})
