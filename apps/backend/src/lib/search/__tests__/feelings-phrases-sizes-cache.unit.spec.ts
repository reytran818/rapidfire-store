import { buildSnapshot, setSnapshotForTesting } from "../catalog"
import { parseSearchQuery } from "../http"
import { MAX_QUERY_CHARS, MAX_RAW_QUERY_CHARS } from "../normalize"
import { buildQueryTokens } from "../query"
import { loadLimits } from "../rate-limit"
import { parseOrdinary, parseRules, phraseIndex } from "../rules"
import { smartSearch, visibleVocabulary } from "../smart-search"
import { MemoryStore } from "../store"
import { applyFeelingPhrases, applyPhrases } from "../synonyms"
import { lightRows } from "./fixtures"

// Round 13. The review's findings, each pinned beside the equality-with-main fixture (main-equality.unit.spec.ts).

const feelingRows = lightRows().map((row, i) => ({
  ...row,
  feelings: i === 0 ? ["relaxed", "couch_lock", "body_high", "head_high"] : [],
}))
const extraRows = lightRows([
  { id: "hc", title: "Camp Fire", brand: "Happy Camper", brandSlug: "happy-camper", category: "flower", categoryName: "Flower" },
]).map((row) => ({ ...row, feelings: [] as string[] }))
const rows = [...feelingRows, ...extraRows]
const snapshot = () => buildSnapshot(rows as never)
const vocab = snapshot().vocab

async function search(input: string, mode: "auto" | "instant" = "auto") {
  const { q, typed } = parseSearchQuery({ q: input })
  setSnapshotForTesting(snapshot())
  const calls: string[] = []
  const raw = jest.fn(async (sql: string) => {
    calls.push(sql)
    return { rows: [{ ...rows[0], meta_text: "", total_n: 1, thc_n: 0 }] }
  })
  try {
    const result = await smartSearch({ db: { raw }, store: new MemoryStore(), limits: loadLimits({}) }, { q, typed, limit: 12, mode, ip: "127.0.0.1" })
    return { result, sql: calls.join("\n") }
  } finally {
    setSnapshotForTesting(null)
  }
}

describe("finding 1: the feeling phrases do not rewrite an ordinary or instant search", () => {
  const typed = ["couch lock", "couch lock og", "body high flower", "head high", "well being", "couch-lock", "body_high"]

  it.each(typed)("applyPhrases leaves %s as typed", (text) => {
    expect(applyPhrases(text.replace(/[_-]/g, " "))).toBe(text.replace(/[_-]/g, " "))
  })

  it.each(typed)("the instant matcher reads %s as separate words", (text) => {
    const words = text.split(/[ _-]/)
    expect(buildQueryTokens(text).map((t) => t.tok)).toEqual(words)
  })

  it("the ordinary scan keeps main's text for couch lock, body high flower, head high and well being", () => {
    expect(parseOrdinary("couch lock", vocab).filters.text).toBe("couch lock")
    expect(parseOrdinary("couch lock", vocab).unmapped).toEqual([])
    expect(parseOrdinary("couch lock og", vocab).filters.text).toBe("couch lock og")
    expect(parseOrdinary("body high flower", vocab).filters.text).toBe("body high")
    expect(parseOrdinary("body high flower", vocab).filters.categories).toEqual(["flower"])
    expect(parseOrdinary("head high", vocab).filters.text).toBe("head high")
    expect(parseOrdinary("well being", vocab).filters.text).toBe("well being")
  })

  it("an applied feeling still reads the phrase: couch lock alone is the couch_lock feeling", () => {
    const parsed = parseRules("couch lock", vocab)
    expect(parsed.filters.feelings).toEqual(["couch_lock"])
    expect(parsed.filters.text).toBe("")
    expect(parseRules("body high", vocab).filters.feelings).toEqual(["body_high"])
    expect(parseRules("head-high", vocab).filters.feelings).toEqual(["head_high"])
  })

  it("the decision collapses the phrases, the ordinary words stay two words", () => {
    expect(applyFeelingPhrases("couch lock og")).toBe("couchlock og")
    expect(applyFeelingPhrases("well being")).toBe("wellbeing")
  })

  it("a phrase beside another word is no feeling and the ordinary search is main's", () => {
    const parsed = parseRules("couch lock og", vocab)
    expect(parsed.filters.feelings).toEqual([])
    expect(parsed.filters.text).toBe("couch lock og")
    expect(parsed.feelings_blocked).toBe(true)
  })

  it("through smartSearch: couch lock og searches the text main searched and the instant mode too", async () => {
    const auto = await search("couch lock og")
    expect(auto.result.filters.text).toBe("couch lock og")
    expect(auto.result.filters.feelings).toEqual([])
    const instant = await search("couch lock og", "instant")
    expect(instant.result.filters.text).toBe("couch lock og")
  })
})

describe("finding 2: 0oz is the size main produced", () => {
  it("adds the 0g size and makes the query structured, so a brand beside it applies", () => {
    const flower = parseOrdinary("0oz flower", vocab)
    expect(flower.filters.sizes).toEqual(["0g"])
    expect(flower.filters.categories).toEqual(["flower"])
    const brand = parseOrdinary("jeeter 0oz", vocab)
    expect(brand.filters.sizes).toEqual(["0g"])
    expect(brand.filters.brands).toEqual(["jeeter"])
    expect(brand.extracted).toBe(true)
    expect(parseRules("jeeter 0oz", vocab).filters.brands).toEqual(["jeeter"])
  })

  it("still stops a feeling: a zero is a stray beside it, and the ordinary search keeps its size", () => {
    const parsed = parseRules("relaxed 0oz", vocab)
    expect(parsed.filters.feelings).toEqual([])
    expect(parsed.feelings_blocked).toBe(true)
    expect(parsed.filters.sizes).toEqual(["0g"])
    expect(parsed.unmapped).toEqual(["relaxed"])
    expect(parseRules("relaxed 0/8oz", vocab).feelings_blocked).toBe(true)
    expect(parseRules("relaxed 0g", vocab).feelings_blocked).toBe(true)
    expect(parseRules("relaxed 1/0oz", vocab).feelings_blocked).toBe(true)
  })

  it("a real size beside a feeling is still clean", () => {
    expect(parseRules("relaxed 1/8oz", vocab).filters.feelings).toEqual(["relaxed"])
    expect(parseRules("relaxed 3.5g", vocab).filters.feelings).toEqual(["relaxed"])
  })
})

describe("finding 3: a long query is cut where it always was", () => {
  const long = `flower ${"- ".repeat(70)}0oz jeeter`

  it("q is the first 120 characters, typed keeps up to the raw cap", () => {
    const parsed = parseSearchQuery({ q: `  ${long}${"x".repeat(2000)}  ` })
    expect(parsed.q).toBe(parsed.typed.slice(0, MAX_QUERY_CHARS))
    expect(parsed.q.length).toBe(MAX_QUERY_CHARS)
    expect(parsed.typed.length).toBe(MAX_RAW_QUERY_CHARS)
    expect(parseSearchQuery({ q: "x".repeat(130) }).q.length).toBe(MAX_QUERY_CHARS)
  })

  it("the ordinary search normalises the first 120 raw characters, not the first 120 after folding", async () => {
    // Folding drops the punctuation: normalising the whole text first would keep words that sit beyond raw character 120.
    const text = `flower ${"! ".repeat(70)}jeeter`
    const { result } = await search(text, "instant")
    expect(result.filters.text).toBe("flower")
    const parsed = parseOrdinary(parseSearchQuery({ q: text }).typed, vocab)
    expect(parsed.filters.brands).toEqual([])
  })

  it("a feeling on a query past the cut is still refused, with the whole text judged", () => {
    const text = `relaxed ${"flower ".repeat(30)}`
    const parsed = parseRules(parseSearchQuery({ q: text }).typed, vocab)
    expect(parsed.filters.feelings).toEqual([])
    expect(parsed.query_too_long).toBe(true)
    // and the ordinary part is the parse of the first 120 characters
    expect(parsed.filters.categories).toEqual(["flower"])
    expect(parsed.unmapped).toEqual(["relaxed"])
  })
})

describe("finding 4: the phrase index is built once per catalog snapshot", () => {
  it("a vocabulary copy sharing the brand and tier lists reuses the index", () => {
    const index = phraseIndex(vocab)
    expect(phraseIndex({ ...vocab, feelings: [] })).toBe(index)
    expect(phraseIndex({ ...vocab, feelings: vocab.feelings.slice(0, 1) })).toBe(index)
  })

  it("a changed catalog builds its own index", () => {
    const other = buildSnapshot(rows.slice(0, 2) as never).vocab
    expect(phraseIndex(other)).not.toBe(phraseIndex(vocab))
  })

  it("the per-request vocabulary is cached per snapshot and channel set", () => {
    const snap = snapshot()
    const a = visibleVocabulary(snap, undefined)
    expect(visibleVocabulary(snap, undefined)).toBe(a)
    const empty = visibleVocabulary(snap, [])
    expect(empty).not.toBe(a)
    expect(visibleVocabulary(snap, [])).toBe(empty)
    expect(empty.potency).toEqual({ with_data: 0, total: 0 })
    const channel = visibleVocabulary(snap, ["sc_1", "sc_2"])
    expect(visibleVocabulary(snap, ["sc_2", "sc_1", "sc_1"])).toBe(channel)
    expect(visibleVocabulary(snapshot(), undefined)).not.toBe(a)
    expect(phraseIndex(visibleVocabulary(snap, undefined))).toBe(phraseIndex(visibleVocabulary(snap, ["sc_1"])))
  })

  it("a search builds the phrase index once, not once per request", async () => {
    const snap = snapshot()
    setSnapshotForTesting(snap)
    try {
      const before = phraseIndex(visibleVocabulary(snap, undefined))
      const raw = jest.fn(async () => ({ rows: [] }))
      for (const q of ["jeeter flower", "relaxed flower", "like zzz-not-a-product"]) {
        await smartSearch({ db: { raw }, store: new MemoryStore(), limits: loadLimits({}) }, { q, limit: 12, mode: "auto", ip: "127.0.0.1" })
      }
      expect(phraseIndex(visibleVocabulary(snap, undefined))).toBe(before)
    } finally {
      setSnapshotForTesting(null)
    }
  })

  it("still hides a feeling no product visible to the channels carries", () => {
    const snap = buildSnapshot(rows.map((r) => ({ ...r, sales_channel_ids: ["sc_a"] })) as never)
    expect(visibleVocabulary(snap, ["sc_a"]).feelings.length).toBeGreaterThan(0)
    expect(visibleVocabulary(snap, ["sc_b"]).feelings).toEqual([])
  })
})
