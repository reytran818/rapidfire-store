import LoyaltyModuleService from "../service"

// adjust_ is the transactional core of adjust(); calling it with a context that
// already carries a transactionManager skips the transaction wrapper, so the
// statement it issues can be inspected without a database. The real-Postgres
// concurrency test is adjust.integration.spec.ts.

type Call = { sql: string; params: unknown[] }

function makeService(rows: unknown[][], existing: unknown[] = []) {
  const calls: Call[] = []
  const ledger: unknown[] = []
  const manager = {
    execute: jest.fn(async (sql: string, params: unknown[]) => {
      calls.push({ sql, params })
      return rows.shift() ?? []
    }),
  }
  const service = Object.create(LoyaltyModuleService.prototype) as any
  service.listLoyaltyAccounts = jest.fn(async () => existing)
  service.createLoyaltyLedgerEntries = jest.fn(async (entry: unknown) => {
    ledger.push(entry)
    return { id: "loyent_1", ...(entry as object) }
  })
  const adjust = (input: Record<string, unknown>) =>
    service.adjust_(input, { transactionManager: manager })
  return { adjust, calls, ledger, service }
}

const account = { id: "loyacc_1", customer_id: "cus_1", points_balance: 12, store_credit_cents: 1234 }

describe("loyalty adjust", () => {
  it("changes the balance with one atomic UPDATE and writes the ledger entry after it", async () => {
    const { adjust, calls, ledger } = makeService([[account]])
    const result = await adjust({ account_id: "loyacc_1", delta_credit_cents: 250, reason: "test" })

    expect(calls).toHaveLength(1)
    const { sql, params } = calls[0]
    expect(sql).toMatch(/UPDATE loyalty_account/)
    expect(sql).toMatch(/store_credit_cents = store_credit_cents \+ \?/)
    expect(sql).toMatch(/store_credit_cents \+ \?::int >= 0/)
    expect(sql).toMatch(/RETURNING/)
    expect(params).toEqual([250, 250, "loyacc_1", false, 250])
    expect(ledger).toEqual([
      expect.objectContaining({ account_id: "loyacc_1", delta_credit_cents: 250, delta_points: 3, reason: "test" }),
    ])
    expect(result.account).toBe(account)
  })

  it("refuses to overdraw, and writes no ledger entry", async () => {
    // The guarded UPDATE matches no row; the account does exist.
    const { adjust, ledger } = makeService([[]], [account])
    await expect(
      adjust({ account_id: "loyacc_1", delta_credit_cents: -5000, reason: "redeem" })
    ).rejects.toThrow(/below zero/)
    expect(ledger).toHaveLength(0)
  })

  it("lets an explicit admin correction go negative", async () => {
    const { adjust, calls } = makeService([[{ ...account, store_credit_cents: -100 }]])
    await adjust({ account_id: "loyacc_1", delta_credit_cents: -1334, reason: "fix", allow_negative: true })
    expect(calls[0].params[3]).toBe(true)
  })

  it("reports an unknown account as not found, writing nothing", async () => {
    const { adjust, ledger } = makeService([[]], [])
    await expect(
      adjust({ account_id: "missing", delta_credit_cents: 1, reason: "x" })
    ).rejects.toThrow(/not found/)
    expect(ledger).toHaveLength(0)
  })

  it("converts delta_points to credit and refuses inconsistent pairs before touching the database", async () => {
    const { adjust, calls } = makeService([[account]])
    await adjust({ account_id: "loyacc_1", delta_points: 2.5, reason: "x" })
    expect(calls[0].params[0]).toBe(250)
    await expect(
      adjust({ account_id: "loyacc_1", delta_points: 2, delta_credit_cents: 250, reason: "x" })
    ).rejects.toThrow(/disagree/)
    expect(calls).toHaveLength(1)
  })
})
