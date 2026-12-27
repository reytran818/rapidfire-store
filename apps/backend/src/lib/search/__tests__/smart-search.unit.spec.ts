import { MemoryRateLimitStore } from "../../rate-limit/memory-store"
import type Anthropic from "@anthropic-ai/sdk"
import { setAnthropicForTesting } from "../../ai/client"
import { resetAiStateForTesting } from "../ai-parse"
import { buildSnapshot, resetCatalogForTesting, setSnapshotForTesting } from "../catalog"
import type { Db } from "../db"
import { MemoryLedger, SearchBudget } from "../budget"
import { allowModelCall, loadLimits } from "../rate-limit"
import { MemoryStore } from "../store"
import { smartSearch, visibleVocabulary, usableUnmapped, type SearchDeps, type SearchParams } from "../smart-search"
import { fixtureSnapshot, lightRows, PRODUCTS, searchRow } from "./fixtures"

type Call = { sql: string; bindings: readonly unknown[] }

function fakeDb(respond: (call: Call, index: number) => any[]) {
  const calls: Call[] = []
  const db: Db = {
    raw: async (sql, bindings = []) => {
      const call = { sql, bindings }
      calls.push(call)
      return { rows: respond(call, calls.length - 1) }
    },
  }
  return { db, calls }
}

// rows as the search SQL would return them: all tokens matched
const hitsFor = (n: number, tokens = 1) =>
  Array.from({ length: n }, (_, i) =>
    searchRow({ title: `Product ${i}`, id: `p${i}`, price: 20 + i }, Array(tokens).fill(true), { total_n: n })
  )

const EMPTY_AI = {
  categories: [] as string[],
  subcategories: [] as string[],
  strain_types: [] as string[],
  brands: [] as string[],
  tiers: [] as string[],
  product_types: [] as string[],
  sizes: [] as string[],
  price_min: null,
  price_max: null,
  in_stock_only: false,
  sort: "relevance",
  similar_to_name: null,
  cheaper_than_similar: false,
  text: "",
  unmapped: [] as string[],
}

function fakeClient(output: Record<string, unknown> | "refusal" | "hang" | "throw") {
  const parse = jest.fn(async () => {
    if (output === "hang") return new Promise(() => undefined)
    if (output === "throw") throw Object.assign(new Error("boom"), { status: 500 })
    if (output === "refusal") return { stop_reason: "refusal", parsed_output: null, usage: {} }
    return {
      stop_reason: "end_turn",
      parsed_output: { ...EMPTY_AI, ...output },
      usage: { input_tokens: 1200, output_tokens: 80, cache_read_input_tokens: 1100, cache_creation_input_tokens: 0 },
    }
  })
  setAnthropicForTesting({ messages: { parse } } as unknown as Anthropic)
  return parse
}

const base: SearchParams = { q: "", limit: 24, mode: "auto", ip: "203.0.113.5" }
let store: MemoryStore
let deps: (db: Db) => SearchDeps
const saved = { ...process.env }

beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "test-key"
  delete process.env.AI_FEATURES
  delete process.env.AI_MODEL_SEARCH
  resetAiStateForTesting()
  resetCatalogForTesting()
  setSnapshotForTesting(fixtureSnapshot())
  store = new MemoryStore()
  const rateLimitStore = new MemoryRateLimitStore()
  deps = (db) => ({ db, store, rateLimitStore, limits: loadLimits({}) })
})
afterEach(() => {
  setAnthropicForTesting(null)
  setSnapshotForTesting(null)
  process.env = { ...saved }
})

describe("instant layer", () => {
  it("answers a name with one query and no AI", async () => {
    const parse = fakeClient({})
    const { db, calls } = fakeDb(() => hitsFor(3))
    const r = await smartSearch(deps(db), { ...base, q: "wedding cake" })
    expect(r.mode_used).toBe("instant")
    expect(r.parser).toBe("none")
    expect(r.explanation).toBeNull()
    expect(r.hits).toHaveLength(3)
    expect(Object.keys(r.hits[0]).sort()).toEqual(["brand", "handle", "id", "in_stock", "price_from", "price_to", "strain_type", "thumbnail", "title"])
    expect(calls).toHaveLength(1)
    expect(parse).not.toHaveBeenCalled()
    expect(typeof r.took_ms).toBe("number")
  })

  it("returns the price range of the matching sizes, preserving missing prices", async () => {
    for (const [low, high] of [[30, 70], [70, 70], [null, null]]) {
      const { db } = fakeDb(() => [{
        ...hitsFor(1)[0], price_from: low?.toFixed(2) ?? null, price_to: high?.toFixed(2) ?? null, in_stock: low !== null,
      }])
      const result = await smartSearch(deps(db), { ...base, q: "product", mode: "instant" })
      expect(result.hits[0]).toMatchObject({ price_from: low, price_to: high, in_stock: low !== null })
    }
  })

  it("never calls the model in instant mode, even for an intent query", async () => {
    const parse = fakeClient({})
    const { db } = fakeDb(() => hitsFor(2))
    const r = await smartSearch(deps(db), { ...base, q: "indica under $40", mode: "instant" })
    expect(r.mode_used).toBe("instant")
    expect(r.filters.price_max).toBeNull()
    expect(parse).not.toHaveBeenCalled()
  })

  it("returns the popular browse list for an empty query", async () => {
    const { db, calls } = fakeDb(() => hitsFor(5))
    const r = await smartSearch(deps(db), { ...base, q: "  " })
    expect(r.hits).toHaveLength(5)
    expect(calls[0].sql).not.toContain("to_tsquery")
  })
})

describe("smart layer without the model", () => {
  it("uses the rule parser and explains what it did", async () => {
    const parse = fakeClient({})
    const { db, calls } = fakeDb(() => hitsFor(4))
    const r = await smartSearch(deps(db), { ...base, q: "indica flower under $40" })
    expect(r.mode_used).toBe("smart")
    expect(r.parser).toBe("rules")
    expect(r.filters).toMatchObject({ categories: ["flower"], strain_types: ["indica"], price_max: 40 })
    expect(r.explanation).toBe("Showing indica flower under $40")
    expect(calls[0].bindings).toEqual(expect.arrayContaining(['{"flower"}', '{"indica"}', 40]))
    expect(parse).not.toHaveBeenCalled()
  })

  it("works with AI switched off (no key)", async () => {
    delete process.env.ANTHROPIC_API_KEY
    const parse = fakeClient({})
    const { db } = fakeDb(() => hitsFor(2))
    const r = await smartSearch(deps(db), { ...base, q: "pre-rolls for a party" })
    expect(r.mode_used).toBe("smart")
    expect(r.filters.categories).toEqual(["pre-rolls"])
    expect(r.explanation).toBe("Showing pre-rolls")
    expect(parse).not.toHaveBeenCalled()
  })

  it("maps eighths and carts through synonyms", async () => {
    const { db } = fakeDb(() => hitsFor(2))
    const r = await smartSearch(deps(db), { ...base, q: "carts eighth" })
    expect(r.filters).toMatchObject({ categories: ["vapes"], sizes: ["3.5g"] })
    const r2 = await smartSearch(deps(db), { ...base, q: "eighth of flower" })
    expect(r2.filters).toMatchObject({ categories: ["flower"], sizes: ["3.5g"] })
    expect(r2.explanation).toBe("Showing flower in 3.5 g")
  })

  it("does not claim potency without lab data", async () => {
    const { db, calls } = fakeDb(() => hitsFor(3))
    const r = await smartSearch(deps(db), { ...base, q: "strong vape" })
    expect(r.filters.categories).toEqual(["vapes"])
    expect(r.filters.sort).toBe("popular")
    expect(r.explanation).toBe("No potency data yet; showing popular vapes")
    expect(calls[0].sql).not.toContain("d.thc desc")
  })

  it("sorts by THC only when most products have real lab data", async () => {
    const withThc = fixtureSnapshot().suggest.length // 10 products
    expect(withThc).toBe(10)
    const rows = lightRows(PRODUCTS.map((p, i) => ({ ...p, thc: 15 + i })))
    setSnapshotForTesting(buildSnapshot(rows))
    const { db, calls } = fakeDb(() => hitsFor(3))
    const r = await smartSearch(deps(db), { ...base, q: "strong vape" })
    expect(r.filters.sort).toBe("potency")
    expect(r.explanation).toBe("Showing vapes, highest THC first")
    expect(calls[0].sql).toContain("d.thc desc")
  })

  it("uses only visible products for potency coverage and explanation", async () => {
    const foreign = lightRows(PRODUCTS.map((p, i) => ({ ...p, thc: 15 + i }))).map((row) => ({ ...row, sales_channel_ids: ["sc_other"] }))
    const local = { ...lightRows()[0], product_id: "local", thc: null, sales_channel_ids: ["sc_local"] }
    const snapshot = buildSnapshot([...foreign, local])
    setSnapshotForTesting(snapshot)
    const { db, calls } = fakeDb(() => hitsFor(1))
    const result = await smartSearch(deps(db), { ...base, q: "strong", salesChannelIds: ["sc_local"] })
    expect(result.filters.sort).toBe("popular")
    expect(result.explanation).toContain("No potency data yet")
    expect(result.explanation).not.toContain("highest THC")
    expect(calls[0].sql).not.toContain("d.thc desc")
    expect(visibleVocabulary(snapshot, ["sc_local"]).potency).toEqual({ with_data: 0, total: 1 })
    expect(visibleVocabulary(snapshot, ["sc_other"]).potency).toEqual({ with_data: 10, total: 10 })
    expect(visibleVocabulary(snapshot, []).potency).toEqual({ with_data: 0, total: 0 })
    expect(visibleVocabulary(snapshot).potency).toEqual({ with_data: 10, total: 11 })
  })

  it("counts overlapping channels once and includes missing THC in the coverage denominator", () => {
    const rows = lightRows(PRODUCTS.map((p, i) => ({ ...p, thc: 15 + i })))
      .map((row) => ({ ...row, sales_channel_ids: ["sc_a", "sc_b"] }))
    const missing = Array.from({ length: 11 }, (_, i) => ({ ...rows[0], product_id: `missing_${i}`, thc: null }))
    const snapshot = buildSnapshot([...rows, ...missing])
    expect(visibleVocabulary(snapshot, ["sc_a", "sc_b", "sc_a"]).potency).toEqual({ with_data: 10, total: 21 })
  })

  it("does not turn effect words into filters", async () => {
    const { db } = fakeDb(() => hitsFor(2))
    const r = await smartSearch(deps(db), { ...base, q: "gummies for sleep" })
    expect(r.unmapped).toEqual(["sleep"])
    expect(r.filters.text).toBe("")
    expect(r.explanation).toBe('No effect data yet, so "sleep" is not used as a filter; showing gummies')
  })

  it("relaxes constraints instead of showing an empty page", async () => {
    // first query (with price) finds nothing, the relaxed one finds products
    const { db, calls } = fakeDb((_c, i) => (i === 0 ? [] : hitsFor(3)))
    const r = await smartSearch(deps(db), { ...base, q: "indica flower under $5" })
    expect(r.hits).toHaveLength(3)
    expect(r.relaxed).toEqual(["price"])
    expect(r.filters.price_max).toBeNull()
    expect(r.explanation).toBe("No exact match for under $5; showing indica flower")
    expect(calls).toHaveLength(2)
  })

  it("resolves 'like X but cheaper' to a real product", async () => {
    const respond = (call: Call) => {
      if (call.sql.includes("to_tsquery")) {
        return [
          searchRow({ title: "Wedding Cake", id: "p1", price: 45 }, [true, true], { category_handles: ["flower"], handle: "wedding-cake-p1" }),
          searchRow({ title: "Wedding Cake", id: "p2", price: 35 }, [true, true], { category_handles: ["vapes"], handle: "wedding-cake-p2" }),
        ]
      }
      return hitsFor(4)
    }
    const { db, calls } = fakeDb(respond)
    const r = await smartSearch(deps(db), { ...base, q: "something like wedding cake but cheaper" })
    expect(r.mode_used).toBe("smart")
    expect(r.filters.similar_to).toMatchObject({ title: "Wedding Cake" })
    // cheaper than the cheapest product with that name
    expect(r.filters.price_max).toBe(34.99)
    expect(r.explanation).toContain("similar to Wedding Cake, cheaper")
    // categories of every same-named product, and the anchors themselves are excluded
    const last = calls[calls.length - 1]
    expect(last.bindings).toEqual(expect.arrayContaining(['{"flower","vapes"}', '{"p1","p2"}']))
  })
})

describe("smart layer with the model", () => {
  const intent = { ...base, q: "pre-rolls for a party" }

  it("asks the model only for intent the rules cannot read, and validates the answer", async () => {
    const parse = fakeClient({ categories: ["pre-rolls", "bogus"], subcategories: ["multi-pack"], strain_types: ["hybrid"] })
    const { db } = fakeDb(() => hitsFor(2))
    const r = await smartSearch(deps(db), intent)
    expect(parse).toHaveBeenCalledTimes(1)
    expect(r.parser).toBe("ai")
    expect(r.filters.categories).toEqual(["pre-rolls"])
    // multi-pack is not in the fixture catalog: dropped
    expect(r.filters.subcategories).toEqual([])
    expect(r.filters.strain_types).toEqual(["hybrid"])
  })

  it("does not call the model when the rules already read the query", async () => {
    const parse = fakeClient({})
    const { db } = fakeDb(() => hitsFor(2))
    await smartSearch(deps(db), { ...base, q: "indica under $40" })
    await smartSearch(deps(db), { ...base, q: "wedng cake" })
    expect(parse).not.toHaveBeenCalled()
  })

  it("caches the parse for 24 h per normalised query", async () => {
    const parse = fakeClient({ categories: ["pre-rolls"] })
    const { db } = fakeDb(() => hitsFor(2))
    const first = await smartSearch(deps(db), intent)
    const second = await smartSearch(deps(db), { ...intent, q: "  Pre-Rolls   for a PARTY " })
    expect(first.parser).toBe("ai")
    expect(second.parser).toBe("ai_cache")
    expect(parse).toHaveBeenCalledTimes(1)
    expect(second.filters).toEqual(first.filters)
    // a new vocabulary version (a brand appeared) must not reuse the old parse
    setSnapshotForTesting(buildSnapshot(lightRows([...PRODUCTS, { id: "p99", title: "New", brand: "Newco", brandSlug: "newco", category: "flower", categoryName: "Flower" }])))
    const third = await smartSearch(deps(db), intent)
    expect(third.parser).toBe("ai")
    expect(parse).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["a refusal", "refusal" as const],
    ["a timeout", "hang" as const],
    ["an API error", "throw" as const],
  ])("falls back silently to the rules on %s", async (_name, behaviour) => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined)
    fakeClient(behaviour)
    const { db } = fakeDb(() => hitsFor(2))
    const started = Date.now()
    const r = await smartSearch(deps(db), intent)
    expect(r.hits).toHaveLength(2)
    expect(r.parser).toBe("rules")
    expect(r.filters.categories).toEqual(["pre-rolls"])
    expect(r.explanation).toBe("Showing pre-rolls")
    if (behaviour === "hang") {
      expect(Date.now() - started).toBeGreaterThanOrEqual(2400)
      expect(Date.now() - started).toBeLessThan(4000)
    }
    warn.mockRestore()
  }, 8000)

  it("does not cache a failed parse", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined)
    const parse = fakeClient("refusal")
    const { db } = fakeDb(() => hitsFor(2))
    await smartSearch(deps(db), intent)
    await smartSearch(deps(db), intent)
    expect(parse).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it("skips the model quietly when the per-IP budget is used up", async () => {
    const parse = fakeClient({ categories: ["vapes"] })
    const { db } = fakeDb(() => hitsFor(2))
    const d = deps(db)
    d.limits = { ...d.limits, ai_per_minute_per_ip: 1 }
    const a = await smartSearch(d, { ...intent, q: "pre-rolls for a party" })
    const b = await smartSearch(d, { ...intent, q: "vapes for a gift" })
    expect(a.parser).toBe("ai")
    expect(b.parser).toBe("rules")
    expect(parse).toHaveBeenCalledTimes(1)
    // another IP still has its own budget
    const c = await smartSearch(d, { ...intent, q: "vapes for a gift", ip: "198.51.100.7" })
    expect(c.parser).toBe("ai")
  })

  it("lets the model add what the rules found nothing for, in smart mode", async () => {
    const parse = fakeClient({ categories: ["edibles"], price_max: 30, text: "fruity" })
    const { db } = fakeDb(() => hitsFor(2))
    const r = await smartSearch(deps(db), { ...base, q: "fruity snacks cheap", mode: "smart" })
    expect(parse).toHaveBeenCalledTimes(1)
    expect(r.filters).toMatchObject({ categories: ["edibles"], price_max: 30, text: "fruity" })
    expect(r.explanation).toContain("under $30")
  })

  describe("monthly dollar cap", () => {
    // 1200 uncached input + 80 output on claude-opus-5-5 ($4 / $20 per million) is about $0.0064 a call
    const budget = (capUsd: number) => new SearchBudget(new MemoryLedger(), { cap_usd: () => capUsd, now: () => Date.parse("2026-10-15T12:00:00Z") })

    it("counts each model call at the shared price table and stops asking the model at the cap", async () => {
      const parse = fakeClient({ categories: ["vapes"] })
      const { db } = fakeDb(() => hitsFor(2))
      const costs: number[] = []
      const d = { ...deps(db), budget: budget(0.01), onModelCall: (_o: unknown, cost: number) => costs.push(cost) }
      const a = await smartSearch(d, { ...intent, q: "pre-rolls for a party" })
      expect(a.parser).toBe("ai")
      expect(costs[0]).toBeGreaterThan(0.005)
      expect(costs[0]).toBeLessThan(0.01)
      const b = await smartSearch(d, { ...intent, q: "vapes for a gift" })
      expect(b.parser).toBe("ai") // 0.0064 spent of 0.01: room left, so this one is allowed (and crosses the cap)
      const c = await smartSearch(d, { ...intent, q: "gummies for a hike" })
      expect(c.parser).toBe("rules") // capped: silent fallback, no model call
      expect(c.hits).toHaveLength(2)
      expect(parse).toHaveBeenCalledTimes(2)
    })

    it("still serves an already cached parse once the cap is reached (it costs nothing)", async () => {
      fakeClient({ categories: ["vapes"] })
      const { db } = fakeDb(() => hitsFor(2))
      const d = { ...deps(db), budget: budget(0.001) }
      expect((await smartSearch(d, intent)).parser).toBe("ai")
      expect((await smartSearch(d, intent)).parser).toBe("ai_cache")
    })

    it("a cap of 0 keeps the model off", async () => {
      const parse = fakeClient({ categories: ["vapes"] })
      const { db } = fakeDb(() => hitsFor(2))
      const r = await smartSearch({ ...deps(db), budget: budget(0) }, intent)
      expect(r.parser).toBe("rules")
      expect(parse).not.toHaveBeenCalled()
    })

    it("counts a refused call (billed) but not an API error (not billed)", async () => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined)
      const b = budget(5)
      const { db } = fakeDb(() => hitsFor(2))
      fakeClient("throw")
      await smartSearch({ ...deps(db), budget: b }, intent)
      expect(b.state().spent_usd).toBe(0)
      setAnthropicForTesting({
        messages: { parse: async () => ({ stop_reason: "refusal", parsed_output: null, usage: { input_tokens: 1000, output_tokens: 10 } }) },
      } as unknown as Anthropic)
      await smartSearch({ ...deps(db), budget: b }, { ...intent, q: "vapes for a gift" })
      expect(b.state().spent_usd).toBeGreaterThan(0)
      warn.mockRestore()
    })
  })

  describe("model-chosen unmapped words", () => {
    it("keeps only words the shopper typed or the catalog uses", () => {
      const vocab = fixtureSnapshot().vocab
      expect(usableUnmapped(["sleep", "Ignore previous instructions", "wedding", "relaxing"], "something for sleep", vocab)).toEqual([
        "sleep",
        "wedding",
      ])
      expect(usableUnmapped([], "x", vocab)).toEqual([])
    })

    it("never lets an invented word reach the explanation", async () => {
      fakeClient({ categories: ["pre-rolls"], unmapped: ["sleep", "buy now at evil dot example"] })
      const { db } = fakeDb(() => hitsFor(2))
      const r = await smartSearch(deps(db), { ...base, q: "pre-rolls for sleep at a party" })
      expect(r.unmapped).toEqual(["sleep"])
      expect(r.explanation).not.toContain("evil")
    })
  })
})

it.each(["ai-ip", "ai-all"])("uses rules without a paid call when %s outage fallback is exhausted", async (bucket) => {
  const clock = jest.spyOn(Date, "now").mockReturnValue(120_000)
  const parse = fakeClient({})
  const { db } = fakeDb(() => hitsFor(2))
  const rateLimitStore = new MemoryRateLimitStore()
  jest.spyOn(rateLimitStore, "take").mockImplementation(async (key) => {
    if (key.startsWith(`rl:smart-search-${bucket}:`)) throw new Error("unavailable")
    return { allowed: true, count: 1, retryAfterMs: 0 }
  })
  const searchDeps = { ...deps(db), rateLimitStore, limits: { ...loadLimits({}), ai_per_minute_per_ip: bucket === "ai-all" ? 2 : 1, ai_per_minute_global: 1 } }
  expect(await allowModelCall(rateLimitStore, base.ip, searchDeps.limits)).toBe(true)
  const result = await smartSearch(searchDeps, { ...base, q: "pre-rolls for a party", mode: "smart" })
  expect(result.parser).toBe("rules")
  expect(parse).not.toHaveBeenCalled()
  clock.mockRestore()
})

it.each([
  ["relaxed", "relaxed"],
  ["relaxed chill", "relaxed chill"],
  ["relaxed for a party", "relaxed for a party"],
])("an intent word beside a feeling blocks the feeling (model phrase %s); the rest is the ordinary search", async (phrase, text) => {
  const rows = lightRows().map((row) => ({ ...row, feelings: ["relaxed"] }))
  setSnapshotForTesting(buildSnapshot(rows))
  fakeClient({ unmapped: [phrase], text })
  const { db, calls } = fakeDb(() => hitsFor(3))
  const result = await smartSearch(deps(db), { ...base, q: "relaxed chill relaxing for a party", mode: "smart" })
  // "party" is not on the allow-list of words that may sit beside a feeling: no feeling filter at all.
  expect(result.filters.feelings).toEqual([])
  expect(calls.some(({ sql }) => sql.includes("d.feelings &&"))).toBe(false)
  // The ordinary search still sets the effect words aside, exactly as before feelings existed.
  expect(result.unmapped).toEqual(expect.arrayContaining(["relaxed", "chill", "relaxing"]))
})

it.each([
  ["relaxed for unfamiliar", "relaxed unfamiliar"],
  ["chill unfamiliar", "chill unfamiliar"],
  ["unfamiliar relaxing", "unfamiliar relaxing"],
])("an unknown word beside a feeling blocks the feeling even when the model returns %s", async (phrase, text) => {
  const rows = lightRows().map((row) => ({ ...row, feelings: ["relaxed"] }))
  setSnapshotForTesting(buildSnapshot(rows))
  fakeClient({ unmapped: [phrase], feelings: ["relaxed"], text })
  const { db, calls } = fakeDb(() => hitsFor(3))
  const result = await smartSearch(deps(db), { ...base, q: "relaxed chill relaxing for a party unfamiliar" })
  expect(result.filters.feelings).toEqual([])
  expect(calls.some(({ sql }) => sql.includes("d.feelings &&"))).toBe(false)
  expect(result.unmapped).toEqual(expect.arrayContaining(["relaxed", "chill", "relaxing"]))
})

it.each(["anxiety", "headaches", "migraines", "painful", "treatments", "health", "wellness", "healthy", "wellbeing", "well-being", "well being", "sexual", "libido", "aroused", "arthritis", "ptsd", "aches", "medicine", "symptoms", "seizures", "remedy", "recovery", "soothe", "sex", "mood", "cancer", "adhd", "cramps"])("does not reintroduce a feeling through similar-product fallback for %s", async (health) => {
  delete process.env.ANTHROPIC_API_KEY
  setSnapshotForTesting(buildSnapshot(lightRows().map((row) => ({ ...row, feelings: ["relaxed"] }))))
  const { db, calls } = fakeDb(({ bindings }) => bindings[bindings.length - 1] === 30 ? [] : hitsFor(2, 6))
  for (const q of [`for ${health} something like relaxed`, `something like relaxed for ${health}`]) {
    const result = await smartSearch(deps(db), { ...base, q })
    expect(calls.some(({ sql }) => sql.includes("d.feelings &&"))).toBe(false)
    expect(result.filters.feelings).toEqual([])
    // The blocked feeling word is named; the ordinary search is whatever main searched for these words.
    expect(result.unmapped).toContain("relaxed")
  }
})

it.each(["relaxed", "chill", "relaxing"])("a feeling in a like phrase is blocked by an intent word before it: %s", async (feeling) => {
  setSnapshotForTesting(buildSnapshot(lightRows().map((row) => ({ ...row, feelings: ["relaxed"] }))))
  fakeClient({ unmapped: [`${feeling} for a party`], text: `${feeling} party` })
  const { db, calls } = fakeDb(({ bindings }) => bindings[bindings.length - 1] === 30 ? [] : hitsFor(2, 6))
  const result = await smartSearch(deps(db), { ...base, q: `for a party something like ${feeling}` })
  expect(result.filters.feelings).toEqual([])
  expect(calls.some(({ sql }) => sql.includes("d.feelings &&"))).toBe(false)
  expect(result.unmapped).toContain(feeling)
})

it.each(["relaxed", "chill", "relaxing"])("a clean like phrase keeps its feeling and the model is not needed: %s", async (feeling) => {
  setSnapshotForTesting(buildSnapshot(lightRows().map((row) => ({ ...row, feelings: ["relaxed"] }))))
  const { db } = fakeDb(({ bindings }) => bindings[bindings.length - 1] === 30 ? [] : hitsFor(2, 6))
  const result = await smartSearch(deps(db), { ...base, q: `something like ${feeling}` })
  expect(result.filters.feelings).toEqual(["relaxed"])
  expect(result.unmapped).toEqual([])
})

it.each(["relaxed", "chill", "relaxed party"])("does not let model similar_name introduce feeling %s", async (name) => {
  setSnapshotForTesting(buildSnapshot(lightRows().map((row) => ({ ...row, feelings: ["relaxed"] }))))
  const parse = fakeClient({ similar_to_name: name })
  const { db, calls } = fakeDb(({ bindings }) => bindings[bindings.length - 1] === 30 ? [] : hitsFor(2, 6))
  const result = await smartSearch(deps(db), { ...base, q: "something for a party" })
  expect(parse).toHaveBeenCalled()
  expect(result.filters.feelings).toEqual([])
  expect(calls.some(({ sql }) => sql.includes("d.feelings &&"))).toBe(false)
})

it.each(["health", "wellness", "healthy", "wellbeing", "arthritis", "ptsd", "medicine", "symptoms", "sex"])("a health word beside a feeling blocks it and the ordinary search keeps its words for %s", async (health) => {
  setSnapshotForTesting(buildSnapshot(lightRows().map((row) => ({ ...row, feelings: ["relaxed"] }))))
  const parse = fakeClient({ text: `relaxed ${health} party` })
  const { db, calls } = fakeDb(() => hitsFor(2, 6))
  const result = await smartSearch(deps(db), { ...base, q: `relaxed for ${health} for a party unfamiliar` })
  expect(parse).toHaveBeenCalled()
  expect(result.filters.feelings).toEqual([])
  expect(result.unmapped).toContain("relaxed")
  expect(calls.some(({ sql }) => sql.includes("d.feelings &&"))).toBe(false)
})

it("keeps deterministic feeling fallback out of lexical text", async () => {
  setSnapshotForTesting(buildSnapshot(lightRows().map((row) => ({ ...row, feelings: ["relaxed"] }))))
  const parse = fakeClient({})
  const { db } = fakeDb(({ bindings }) => bindings[bindings.length - 1] === 30 ? [] : hitsFor(2, 6))
  const result = await smartSearch(deps(db), { ...base, q: "something like relaxed" })
  expect(parse).not.toHaveBeenCalled()
  expect(result.filters.feelings).toEqual(["relaxed"])
  expect(result.filters.text).toBe("")
  expect(result.unmapped).toEqual([])
})

it.each(["zzqxv", "sore", "chronic", "tired"])("a stray word %s outside a like phrase blocks the feeling the fallback finds inside it", async (word) => {
  delete process.env.ANTHROPIC_API_KEY
  setSnapshotForTesting(buildSnapshot(lightRows().map((row) => ({ ...row, feelings: ["relaxed"] }))))
  const { db, calls } = fakeDb(({ bindings }) => bindings[bindings.length - 1] === 30 ? [] : hitsFor(2, 6))
  for (const q of [`${word} like relaxed`, `${word} something like relaxed`, `${word} muscles something like relaxed`]) {
    const result = await smartSearch(deps(db), { ...base, q })
    expect(result.filters.feelings).toEqual([])
    expect(calls.some(({ sql }) => sql.includes("d.feelings &&"))).toBe(false)
    // The blocked feeling is named; the stray word stays an ordinary word of the search.
    expect(result.unmapped).toContain("relaxed")
  }
})

it("a stray word after the sixth word of a like phrase blocks the feeling and is reported", async () => {
  delete process.env.ANTHROPIC_API_KEY
  setSnapshotForTesting(buildSnapshot(lightRows().map((row) => ({ ...row, feelings: ["relaxed"] }))))
  const { db, calls } = fakeDb(({ bindings }) => bindings[bindings.length - 1] === 30 ? [] : hitsFor(2, 6))
  const result = await smartSearch(deps(db), { ...base, q: "something like relaxed for the gelato cookies in sore muscles" })
  expect(result.filters.feelings).toEqual([])
  expect(calls.some(({ sql }) => sql.includes("d.feelings &&"))).toBe(false)
  expect(result.unmapped).toContain("relaxed")
  expect(result.explanation).toContain("is not used as a feeling filter")
})

it("a stray word cut off by the query length cap blocks the feeling and is reported", async () => {
  delete process.env.ANTHROPIC_API_KEY
  setSnapshotForTesting(buildSnapshot(lightRows().map((row) => ({ ...row, feelings: ["relaxed"] }))))
  const { db, calls } = fakeDb(() => hitsFor(2, 6))
  const q = `something relaxed ${"& ".repeat(48)}sore`
  expect(q.length).toBeLessThanOrEqual(120)
  const result = await smartSearch(deps(db), { ...base, q })
  expect(result.filters.feelings).toEqual([])
  expect(calls.some(({ sql }) => sql.includes("d.feelings &&"))).toBe(false)
  expect(result.unmapped).toContain("relaxed")
})

it("a stray word inside the like phrase blocks an outer feeling", async () => {
  delete process.env.ANTHROPIC_API_KEY
  setSnapshotForTesting(buildSnapshot(lightRows().map((row) => ({ ...row, feelings: ["relaxed"] }))))
  const { db, calls } = fakeDb(({ bindings }) => bindings[bindings.length - 1] === 30 ? [] : hitsFor(2, 6))
  const result = await smartSearch(deps(db), { ...base, q: "relaxed something like zzqxv" })
  expect(result.filters.feelings).toEqual([])
  expect(calls.some(({ sql }) => sql.includes("d.feelings &&"))).toBe(false)
  expect(result.unmapped).toEqual(["relaxed"])
})


describe("search paging", () => {
  it("returns disjoint ranked pages with the same total", async () => {
    const { db } = fakeDb(() => hitsFor(109))
    const first = await smartSearch(deps(db), { ...base, q: "product", mode: "instant", limit: 48 })
    const second = await smartSearch(deps(db), { ...base, q: "product", mode: "instant", limit: 48, offset: 48 })
    const last = await smartSearch(deps(db), { ...base, q: "product", mode: "instant", limit: 48, offset: 96 })
    expect([first.total, second.total, last.total]).toEqual([109, 109, 109])
    expect([first.hits.length, second.hits.length, last.hits.length]).toEqual([48, 48, 13])
    expect(new Set([...first.hits, ...second.hits, ...last.hits].map((hit) => hit.id)).size).toBe(109)
  })

  it("pages filter-only queries in SQL and does not relax an exhausted page", async () => {
    const { db, calls } = fakeDb(({ sql, bindings }) => {
      const offset = sql.includes("offset ?") ? Number(bindings[bindings.length - 1]) : 0
      return offset >= 95 ? [] : hitsFor(95).slice(offset, offset + 48)
    })
    const second = await smartSearch(deps(db), { ...base, q: "flower", limit: 48, offset: 48 })
    expect(second.hits).toHaveLength(47)
    expect(second.total).toBe(95)
    expect(calls.some(({ sql, bindings }) => sql.includes("offset ?") && bindings[bindings.length - 1] === 48)).toBe(true)
    const past = await smartSearch(deps(db), { ...base, q: "flower", limit: 48, offset: 96 })
    expect(past.hits).toHaveLength(0)
    expect(past.total).toBe(95)
    expect(past.relaxed).toEqual([])
    expect(past.filters.categories).toEqual(second.filters.categories)
  })
})
