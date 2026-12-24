import { monthKey, MemoryLedger, searchBudgetUsd, SearchBudget, usageCostUsd, type BudgetLedger } from "../budget"

const usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

describe("searchBudgetUsd", () => {
  it("defaults to 25 and reads the env", () => {
    expect(searchBudgetUsd({})).toBe(25)
    expect(searchBudgetUsd({ AI_SEARCH_MONTHLY_BUDGET_USD: "10.5" })).toBe(10.5)
    expect(searchBudgetUsd({ AI_SEARCH_MONTHLY_BUDGET_USD: "0" })).toBe(0)
    expect(searchBudgetUsd({ AI_SEARCH_MONTHLY_BUDGET_USD: "junk" })).toBe(25)
    expect(searchBudgetUsd({ AI_SEARCH_MONTHLY_BUDGET_USD: "-3" })).toBe(25)
  })
})

describe("usageCostUsd", () => {
  it("prices tokens from the shared table (unknown models at the highest rate)", () => {
    // claude-opus-5-5: $4 in, $20 out per million
    expect(usageCostUsd("claude-opus-5-5", usage)).toBeCloseTo(0.004 + 0.002, 6)
    expect(usageCostUsd("claude-some-new-model", usage)).toBeGreaterThan(usageCostUsd("claude-opus-5-5", usage))
  })
})

describe("SearchBudget", () => {
  let now = Date.parse("2026-10-10T00:00:00Z")
  const make = (ledger: BudgetLedger, cap: number) => new SearchBudget(ledger, { cap_usd: () => cap, now: () => now, refresh_ms: 1000 })

  it("has room until the month's spend reaches the cap", async () => {
    const b = make(new MemoryLedger(), 0.01)
    expect(await b.hasRoom()).toBe(true)
    await b.record("claude-opus-5-5", usage) // 0.006
    expect(await b.hasRoom()).toBe(true)
    await b.record("claude-opus-5-5", usage) // 0.012
    expect(await b.hasRoom()).toBe(false)
    expect(b.state().spent_usd).toBeCloseTo(0.012, 6)
  })

  it("shares the total between processes through the ledger", async () => {
    const ledger = new MemoryLedger()
    const a = make(ledger, 0.01)
    const b = make(ledger, 0.01)
    await a.record("claude-opus-5-5", usage)
    await a.record("claude-opus-5-5", usage)
    now += 2000 // b re-reads the ledger after its refresh interval
    expect(await b.hasRoom()).toBe(false)
  })

  it("starts a new month from zero", async () => {
    const ledger = new MemoryLedger()
    const b = make(ledger, 0.01)
    await b.record("claude-opus-5-5", usage)
    await b.record("claude-opus-5-5", usage)
    expect(await b.hasRoom()).toBe(false)
    now = Date.parse("2026-11-01T00:00:01Z")
    expect(monthKey(now)).toBe("2026-11")
    expect(await b.hasRoom()).toBe(true)
  })

  it("a cap of 0 is never open, and a broken ledger never throws", async () => {
    expect(await make(new MemoryLedger(), 0).hasRoom()).toBe(false)
    const broken: BudgetLedger = {
      read: async () => {
        throw new Error("db down")
      },
      add: async () => {
        throw new Error("db down")
      },
    }
    const b = make(broken, 1)
    expect(await b.hasRoom()).toBe(true)
    await expect(b.record("claude-opus-5-5", usage)).resolves.toBeGreaterThan(0)
    expect(b.state().spent_usd).toBeGreaterThan(0) // still counted in memory
    expect(await b.record("claude-opus-5-5", null)).toBe(0)
  })
})
