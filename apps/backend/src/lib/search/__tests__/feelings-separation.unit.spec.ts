import { setSnapshotForTesting, buildSnapshot } from "../catalog"
import { smartSearch } from "../smart-search"
import { MemoryStore } from "../store"
import { loadLimits } from "../rate-limit"
import { parseRules } from "../rules"
import { lightRows } from "./fixtures"

// Round 12: the feeling decision answers ONE question (is a feeling filter applied?). It never changes how the
// rest of the query is searched: names, brands, tiers and ordinary words keep working beside feeling words.

const baseRows = lightRows().map((row, i) => ({ ...row, feelings: i === 0 ? ["relaxed", "energetic", "sleepy", "happy"] : [] }))
const extraRows = lightRows([
  { id: "sj", title: "Sleepy Joe", category: "flower", categoryName: "Flower" },
  { id: "hc", title: "Camp Fire", brand: "Happy Camper", brandSlug: "happy-camper", category: "flower", categoryName: "Flower" },
  { id: "cb", title: "Mint Bites", brand: "Chill Brothers", brandSlug: "chill-brothers", category: "edibles", categoryName: "Edibles" },
  { id: "hh", title: "House Flower", category: "flower", categoryName: "Flower", tier: "happy-hour" },
]).map((row) => ({ ...row, feelings: [] as string[] }))
const rows = [...baseRows, ...extraRows]
const snapshot = () => buildSnapshot(rows as never)
const vocab = snapshot().vocab

async function search(q: string) {
  setSnapshotForTesting(snapshot())
  const calls: string[] = []
  const raw = jest.fn(async (sql: string) => {
    calls.push(sql)
    return { rows: [{ ...rows[0], meta_text: "", total_n: 1, thc_n: 0 }] }
  })
  try {
    const result = await smartSearch({ db: { raw }, store: new MemoryStore(), limits: loadLimits({}) }, { q, limit: 12, mode: "auto", ip: "127.0.0.1" })
    return { result, sql: calls.join("\n") }
  } finally {
    setSnapshotForTesting(null)
  }
}

describe("a feeling word in a plain name search does not swallow the rest of the name", () => {
  it("sleepy joe keeps joe in the text search (the product Sleepy Joe is findable) and applies no feeling", async () => {
    const parsed = parseRules("sleepy joe", vocab)
    expect(parsed.filters.feelings).toEqual([])
    expect(parsed.filters.text).toBe("joe")
    expect(parsed.unmapped).toEqual(["sleepy"])
    const { result, sql } = await search("sleepy joe")
    expect(result.filters.feelings).toEqual([])
    expect(result.filters.text).toBe("joe")
    expect(sql).not.toContain("d.feelings &&")
    expect(result.explanation).toContain('"sleepy" is not used as a feeling filter')
  })

  it("sleepy alone is still a feeling filter", () => {
    const parsed = parseRules("sleepy", vocab)
    expect(parsed.filters.feelings).toEqual(["sleepy"])
    expect(parsed.filters.text).toBe("")
  })

  it("a brand whose name starts with a feeling word matches as a name (happy camper, chill brothers)", async () => {
    // "happy" is a feeling this catalog carries, and "chill" a synonym of one it carries: the brand still wins.
    for (const [query, name] of [["happy camper", "happy camper"], ["chill brothers", "chill brothers"]] as const) {
      const parsed = parseRules(query, vocab)
      expect(parsed.filters.feelings).toEqual([])
      expect(parsed.filters.text).toBe(name)
      expect(parsed.unmapped).toEqual([])
      expect(parsed.feelings_blocked).toBe(false)
      const { result, sql } = await search(query)
      expect(result.mode_used).toBe("instant")
      expect(result.explanation).toBeNull()
      expect(sql).not.toContain("d.feelings &&")
    }
  })

  it("the brand is a filter once the query has another filter, and still no feeling", () => {
    const parsed = parseRules("happy camper flower", vocab)
    expect(parsed.filters.brands).toEqual(["happy-camper"])
    expect(parsed.filters.categories).toEqual(["flower"])
    expect(parsed.filters.feelings).toEqual([])
    expect(parsed.filters.text).toBe("")
    expect(parsed.unmapped).toEqual([])
  })

  it("a tier named after a feeling word is a tier, not a feeling", () => {
    const parsed = parseRules("happy hour", vocab)
    expect(parsed.filters.tiers).toEqual(["happy-hour"])
    expect(parsed.filters.feelings).toEqual([])
    expect(parsed.unmapped).toEqual([])
  })

  it("chill alone is still the relaxed feeling when no brand is named Chill", () => {
    expect(parseRules("chill", vocab).filters.feelings).toEqual(["relaxed"])
  })
})

describe("health and feeling words that were never effect words stay ordinary words outside a feeling", () => {
  const words = [
    "treats", "treat", "cure", "heal", "help", "ease", "soothe", "aches", "health", "recovery", "restorative", "remedy", "benefits",
    "symptoms", "sex", "sexy", "cancer", "ill", "sick", "doctor", "patient", "condition", "disease", "prescription",
    "social", "hungry", "motivated", "talkative", "tingly", "sedated",
  ]

  it.each(words)("%s alone keeps its text, adds no feeling and no feeling note", async (word) => {
    const parsed = parseRules(word, vocab)
    expect(parsed.filters.text).toBe(word)
    expect(parsed.filters.feelings).toEqual([])
    expect(parsed.unmapped).toEqual([])
    expect(parsed.extracted).toBe(false)
    const { result, sql } = await search(word)
    expect(result.mode_used).toBe("instant")
    expect(result.explanation).toBeNull()
    expect(result.unmapped).toEqual([])
    expect(result.filters.text).toBe(word)
    expect(sql).not.toContain("d.feelings &&")
  })

  it.each(words)("%s beside an ordinary filter is still searched as text", (word) => {
    const parsed = parseRules(`${word} gummies under $20`, vocab)
    expect(parsed.filters.text).toBe(word)
    expect(parsed.filters.subcategories).toEqual(["gummy"])
    expect(parsed.filters.price_max).toBe(20)
    expect(parsed.filters.feelings).toEqual([])
    expect(parsed.unmapped).toEqual([])
  })

  it("a brand or tier that starts with such a word still matches as a name", () => {
    const named = buildSnapshot([
      ...rows,
      ...lightRows([
        { id: "t1", title: "Cure Bar", brand: "Cure Labs", brandSlug: "cure-labs", category: "edibles", categoryName: "Edibles" },
        { id: "t2", title: "Social Mix", brand: "Social Club", brandSlug: "social-club", category: "flower", categoryName: "Flower" },
      ]).map((row) => ({ ...row, feelings: [] as string[] })),
    ] as never).vocab
    expect(parseRules("cure labs", named).filters.text).toBe("cure labs")
    expect(parseRules("cure labs gummies", named).filters.brands).toEqual(["cure-labs"])
    expect(parseRules("social club flower", named).filters.brands).toEqual(["social-club"])
    expect(parseRules("social club", named).filters.feelings).toEqual([])
  })

  it("a feeling the catalog carries still applies when nothing else is wrong", () => {
    const withSocial = buildSnapshot(baseRows.map((row, i) => (i === 1 ? { ...row, feelings: ["social"] } : row)) as never).vocab
    expect(parseRules("social", withSocial).filters.feelings).toEqual(["social"])
    expect(parseRules("social", vocab).filters.feelings).toEqual([])
  })
})

describe("an applied feeling removes only its own words from the text", () => {
  it("keeps the brand and category of the query as filters beside the feeling", () => {
    const parsed = parseRules("relaxed jeeter", vocab)
    expect(parsed.filters.feelings).toEqual(["relaxed"])
    expect(parsed.filters.brands).toEqual(["jeeter"])
    expect(parsed.filters.text).toBe("")
    const withCategory = parseRules("something relaxed in flower under $50", vocab)
    expect(withCategory.filters.feelings).toEqual(["relaxed"])
    expect(withCategory.filters.categories).toEqual(["flower"])
    expect(withCategory.filters.price_max).toBe(50)
    expect(withCategory.filters.text).toBe("")
  })
})
