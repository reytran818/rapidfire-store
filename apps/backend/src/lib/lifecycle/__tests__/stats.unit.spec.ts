import { ABANDONED_STATS_SQL, loadAbandonedSummary, summaryFromAggregate } from "../stats"

describe("abandoned-cart totals are computed in SQL, over every row", () => {
  it("the query counts all rows (no row cap), skips deleted rows and never uses a bare question mark", () => {
    expect(ABANDONED_STATS_SQL).toMatch(/from abandoned_cart/i)
    expect(ABANDONED_STATS_SQL).toMatch(/deleted_at is null/i)
    expect(ABANDONED_STATS_SQL).not.toMatch(/\blimit\b/i)
    expect(ABANDONED_STATS_SQL).not.toMatch(/\?/)
    // Only carts that were actually reminded are in every figure.
    expect(ABANDONED_STATS_SQL).toMatch(/reminders_sent > 0/)
    // Recovered value is summed from the stored (paid, item subtotal) values of recovered rows only.
    expect(ABANDONED_STATS_SQL).toMatch(/sum\(recovered_value_cents\)[^,]*status = 'recovered'/)
  })

  it("maps the aggregate row (Postgres returns counts as strings) to the page's numbers", () => {
    expect(
      summaryFromAggregate({ reminded: "2400", emails_sent: "3900", recovered: "120", recovered_value_cents: "987654", stopped: "2100", active: "300" })
    ).toEqual({
      reminded: 2400,
      emails_sent: 3900,
      recovered: 120,
      recovery_rate_percent: 5,
      recovered_value_cents: 987654,
      stopped: 2100,
      active: 300,
    })
  })

  it("rounds the recovery rate to a tenth of a percent and survives zero reminded carts and a missing row", () => {
    expect(summaryFromAggregate({ reminded: "3", emails_sent: "3", recovered: "1", recovered_value_cents: "100", stopped: "0", active: "2" }).recovery_rate_percent).toBe(33.3)
    expect(summaryFromAggregate({ reminded: "0", emails_sent: "0", recovered: "0", recovered_value_cents: "0", stopped: "0", active: "0" })).toMatchObject({
      reminded: 0,
      recovery_rate_percent: 0,
    })
    expect(summaryFromAggregate(undefined)).toMatchObject({ reminded: 0, recovered_value_cents: 0 })
  })

  it("loadAbandonedSummary runs the one query and returns the mapped numbers", async () => {
    const raw = jest.fn(async () => ({ rows: [{ reminded: "1500", emails_sent: "2000", recovered: "30", recovered_value_cents: "5000", stopped: "1400", active: "70" }] }))
    const out = await loadAbandonedSummary({ raw } as never)
    expect(raw).toHaveBeenCalledTimes(1)
    expect(out).toMatchObject({ reminded: 1500, recovered: 30, recovery_rate_percent: 2, recovered_value_cents: 5000 })
  })
})
