import { cachedOrderFacts, clearFactsCache, factsGeneratedAt } from "../facts"
import reportsCacheClear, { config } from "../../../subscribers/reports-cache-clear"

const fixture = () => {
  const raw = jest.fn(async () => ({ rows: [] }))
  const scope = { resolve: (key: string) => {
    if (key === "__pg_connection__") return { raw }
    if (key === "staff") return { listStaffFlags: async () => [] }
    if (key === "loyalty") return { listLoyaltyAccounts: async () => [] }
    throw new Error("Unexpected dependency")
  } } as never
  return { scope, raw }
}

describe("fresh report admission", () => {
  beforeEach(() => {
    jest.resetModules()
  })

  // Each test uses its own module state; invalidation must not reset refresh admission.
  const freshModule = () => require("../facts") as typeof import("../facts")

  it("shares overlapping fresh, cached and invalidated reads even past the interval", async () => {
    const facts = freshModule()
    const { scope, raw } = fixture()
    let finish!: (value: { rows: never[] }) => void
    raw.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const first = facts.freshOrderFacts(scope, 10_000)
    facts.clearFactsCache()
    const second = facts.freshOrderFacts(scope, 20_000)
    const third = facts.cachedOrderFacts(scope, 20_000)
    expect(second).toBe(first)
    expect(third).toBe(first)
    expect(raw).toHaveBeenCalledTimes(1)
    finish({ rows: [] })
    await expect(first).resolves.toEqual([])
  })

  it("reuses a refresh for five seconds across invalidation, then replaces the ordinary cache", async () => {
    const facts = freshModule()
    const { scope, raw } = fixture()
    await facts.cachedOrderFacts(scope, 1_000)
    const first = facts.freshOrderFacts(scope, 10_000)
    await first
    facts.clearFactsCache()
    expect(facts.freshOrderFacts(scope, 14_999)).toBe(first)
    expect(raw).toHaveBeenCalledTimes(2)
    await facts.freshOrderFacts(scope, 15_000)
    await facts.cachedOrderFacts(scope, 15_001)
    expect(raw).toHaveBeenCalledTimes(3)
    expect(facts.factsGeneratedAt()).toBe(new Date(15_000).toISOString())
  })

  it("never replaces newer event-invalidated facts with the previous refresh result", async () => {
    const facts = freshModule()
    const { scope, raw } = fixture()
    await facts.freshOrderFacts(scope, 10_000)
    facts.clearFactsCache()
    const newer = facts.cachedOrderFacts(scope, 11_000)
    await newer
    expect(facts.freshOrderFacts(scope, 12_000)).toBe(newer)
    expect(facts.factsGeneratedAt()).toBe(new Date(11_000).toISOString())
    expect(raw).toHaveBeenCalledTimes(2)
  })

  it("does not start a forced load within five seconds of an ordinary load", async () => {
    const facts = freshModule()
    const { scope, raw } = fixture()
    const first = facts.cachedOrderFacts(scope, 10_000)
    await first
    expect(facts.freshOrderFacts(scope, 10_001)).toBe(first)
    expect(raw).toHaveBeenCalledTimes(1)
    await facts.freshOrderFacts(scope, 15_000)
    expect(raw).toHaveBeenCalledTimes(2)
  })

  it("does not restore invalidated refresh facts to the ordinary 60-second cache", async () => {
    const facts = freshModule()
    const { scope, raw } = fixture()
    const old = facts.freshOrderFacts(scope, 10_000)
    await old
    facts.clearFactsCache()
    expect(facts.freshOrderFacts(scope, 11_000)).toBe(old)
    expect(facts.factsGeneratedAt()).toBe(new Date(10_000).toISOString())
    await facts.cachedOrderFacts(scope, 12_000)
    expect(raw).toHaveBeenCalledTimes(2)
    expect(facts.factsGeneratedAt()).toBe(new Date(12_000).toISOString())
  })

  it("reuses the latest load after successive event invalidations", async () => {
    const facts = freshModule()
    const { scope, raw } = fixture()
    await facts.freshOrderFacts(scope, 10_000)
    facts.clearFactsCache()
    const newer = facts.cachedOrderFacts(scope, 11_000)
    await newer
    facts.clearFactsCache()
    expect(facts.freshOrderFacts(scope, 12_000)).toBe(newer)
    expect(facts.factsGeneratedAt()).toBe(new Date(11_000).toISOString())
    expect(raw).toHaveBeenCalledTimes(2)
  })

  it("throttles failed fresh loads too and recovers after the interval", async () => {
    const facts = freshModule()
    const { scope, raw } = fixture()
    raw.mockRejectedValueOnce(new Error("read unavailable"))
    const first = facts.freshOrderFacts(scope, 10_000)
    await expect(first).rejects.toThrow("read unavailable")
    expect(facts.factsGeneratedAt()).toBeNull()
    await expect(facts.freshOrderFacts(scope, 10_001)).rejects.toThrow("read unavailable")
    expect(raw).toHaveBeenCalledTimes(1)
    await expect(facts.freshOrderFacts(scope, 15_000)).resolves.toEqual([])
    expect(raw).toHaveBeenCalledTimes(2)
  })

  it("invalidates the ordinary cache for every configured payment or cancellation event", async () => {
    const { scope, raw } = fixture()
    expect(config.event).toEqual(["payment.captured", "payment.refunded", "order.canceled"])
    for (const _event of config.event as string[]) {
      clearFactsCache()
      await cachedOrderFacts(scope, 1_000)
      expect(factsGeneratedAt()).not.toBeNull()
      await reportsCacheClear()
      expect(factsGeneratedAt()).toBeNull()
    }
    expect(raw).toHaveBeenCalledTimes(3)
  })
})
