import fs from "fs"
import path from "path"
import { buildSnapshot, setSnapshotForTesting } from "../catalog"
import { parseSearchQuery } from "../http"
import { normalizeQuery } from "../normalize"
import { buildQueryTokens } from "../query"
import { loadLimits } from "../rate-limit"
import { parseOrdinary, parseRules } from "../rules"
import { smartSearch } from "../smart-search"
import { MemoryStore } from "../store"
import { lightRows } from "./fixtures"

// The ordinary search and the instant matcher are the code of main for every query, except two declared
// differences (below). The expectations are NOT written by hand: main-parses.json holds what the parser of main
// itself produced (see its "provenance" entry) for every query listed there: ordinary words, sizes (including
// zero sizes), prices, sorts, brands, tiers, "like X", effect and health words, couch lock / body high / head
// high / well being, and long punctuated queries over 120 characters. Per query it holds the text main's
// route handed on (`q`), main's normalizeQuery, main's parseRules and main's buildQueryTokens.
//
// Declared differences from main (everything else must be equal):
//   1. Words that are keys of Object.prototype ("constructor", "toString") are plain words, not crashes.
//   2. A brand or tier whose name STARTS with an effect or feeling word ("Happy Camper", "Chill Brothers",
//      "Happy Hour") matches as a name instead of being swallowed by the effect word.
// A query whose feeling applies returns the feeling parse (a feature), so it is listed in FEELING_APPLIES.

type MainEntry = {
  input: string
  q: string
  normalized: string
  parse: Record<string, unknown> & { filters: Record<string, unknown> }
  instant: unknown
}
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "main-parses.json"), "utf8")) as { entries: MainEntry[] }

// Exactly the rows the fixture was produced with.
const base = lightRows().map((row, i) => ({ ...row, feelings: i === 0 ? ["relaxed", "energetic", "sleepy", "happy"] : [] }))
const extra = lightRows([
  { id: "sj", title: "Sleepy Joe", category: "flower", categoryName: "Flower" },
  { id: "hc", title: "Camp Fire", brand: "Happy Camper", brandSlug: "happy-camper", category: "flower", categoryName: "Flower" },
  { id: "cb", title: "Mint Bites", brand: "Chill Brothers", brandSlug: "chill-brothers", category: "edibles", categoryName: "Edibles" },
  { id: "hh", title: "House Flower", category: "flower", categoryName: "Flower", tier: "happy-hour" },
  { id: "nf", title: "Plain Value Flower", category: "flower", categoryName: "Flower", tier: "no-frills" },
]).map((row) => ({ ...row, feelings: [] as string[] }))
const rows = [...base, ...extra]
const vocab = buildSnapshot(rows as never).vocab

/** Inputs where a brand or tier named after an effect word wins over the word (declared difference 2). */
const NAMED_AFTER_EFFECT_WORD = new Set([
  "happy camper", "happy camper flower", "chill brothers", "happy hour",
])

/** The queries (in fixture order) on which a feeling of THIS catalog applies: there the feeling parse is returned. */
const FEELING_APPLIES = [
  "relaxed sleepy", "relaxed flower", "sleepy", "relaxed", "energetic sativa", "relaxing", "chill", "happy",
]

/** The decision-only fields and the feelings list: not part of the ordinary search. */
function ordinaryView(parse: Record<string, unknown>) {
  const { feelings_blocked, shape_stray, phrase_stray, query_too_long, ...rest } = parse as Record<string, unknown>
  void feelings_blocked
  void shape_stray
  void phrase_stray
  void query_too_long
  const filters = { ...(rest.filters as Record<string, unknown>) }
  delete filters.feelings
  return { ...rest, filters }
}

const entries = fixture.entries

describe("main-parses.json", () => {
  it("pins at least 120 queries, including the review's phrases, zero sizes and long queries", () => {
    expect(entries.length).toBeGreaterThanOrEqual(120)
    const inputs = new Set(entries.map((e) => e.input))
    for (const must of ["couch lock", "couch lock og", "body high flower", "head high", "well being", "0oz flower", "jeeter 0oz"]) {
      expect(inputs.has(must)).toBe(true)
    }
    expect(entries.filter((e) => e.input.length > 120).length).toBeGreaterThanOrEqual(15)
  })
})

describe("the ordinary search equals main", () => {
  it.each(entries.map((e) => [e.input.slice(0, 80), e] as const))("%s", (_label, entry) => {
    const { q, typed } = parseSearchQuery({ q: entry.input })
    // The route hands the ordinary path the very text main handed it.
    expect(q).toBe(entry.q)
    expect(normalizeQuery(q)).toBe(entry.normalized)
    // The ordinary parse of what the parser is given (the longer typed text) is main's parse of q.
    if (!NAMED_AFTER_EFFECT_WORD.has(entry.input)) {
      expect(ordinaryView(parseOrdinary(typed, vocab) as never)).toEqual(ordinaryView(entry.parse))
    }
  })

  it("only the declared queries differ from main", () => {
    const differing = entries
      .filter((e) => {
        const { typed } = parseSearchQuery({ q: e.input })
        return JSON.stringify(ordinaryView(parseOrdinary(typed, vocab) as never)) !== JSON.stringify(ordinaryView(e.parse))
      })
      .map((e) => e.input)
    expect(differing.sort()).toEqual(Array.from(NAMED_AFTER_EFFECT_WORD).sort())
  })
})

describe("parseRules returns main's parse whenever no feeling applies", () => {
  it.each(entries.map((e) => [e.input.slice(0, 80), e] as const))("%s", (_label, entry) => {
    const { typed } = parseSearchQuery({ q: entry.input })
    const parsed = parseRules(typed, vocab)
    if (parsed.filters.feelings.length > 0 || NAMED_AFTER_EFFECT_WORD.has(entry.input)) return
    expect(ordinaryView(parsed as never)).toEqual(ordinaryView(entry.parse))
  })

  it("lists exactly the queries whose feeling applies", () => {
    const applies = entries
      .filter((e) => parseRules(parseSearchQuery({ q: e.input }).typed, vocab).filters.feelings.length > 0)
      .map((e) => e.input)
    expect(applies).toEqual(FEELING_APPLIES)
  })
})

describe("the instant matcher equals main", () => {
  it.each(entries.map((e) => [e.input.slice(0, 80), e] as const))("%s", (_label, entry) => {
    expect(JSON.parse(JSON.stringify(buildQueryTokens(parseSearchQuery({ q: entry.input }).q)))).toEqual(entry.instant)
  })

  it.each(entries.map((e) => [e.input.slice(0, 80), e] as const))("smartSearch in instant mode searches main's text: %s", async (_label, entry) => {
    const { q, typed } = parseSearchQuery({ q: entry.input })
    setSnapshotForTesting(buildSnapshot(rows as never))
    try {
      const raw = jest.fn(async () => ({ rows: [] }))
      const result = await smartSearch(
        { db: { raw }, store: new MemoryStore(), limits: loadLimits({}) },
        { q, typed, limit: 12, mode: "instant", ip: "127.0.0.1" }
      )
      expect(result.filters.text).toBe(entry.normalized)
    } finally {
      setSnapshotForTesting(null)
    }
  })
})
