import fs from "fs"
import path from "path"
import { buildSnapshot, resetCatalogForTesting, setSnapshotForTesting } from "../catalog"
import { parseSearchQuery } from "../http"
import { normalizeQuery, tokenize } from "../normalize"
import { loadLimits } from "../rate-limit"
import { smartSearch } from "../smart-search"
import { MemoryStore } from "../store"
import { applyFeelingPhrases, FEELING_SYNONYMS } from "../synonyms"
import { catalogRows, mockDb, type DbKind } from "./main-response-support"

// The RESPONSE (explanation and unmapped), not only the parse, equals main's for every query that has no feeling
// word. main-responses.json holds what smartSearch of main itself answered (see its "provenance") for the same
// queries as main-parses.json plus the "like"/effect/health queries of the round-14 review, in smart and auto mode,
// over the same mocked database rows (some of them AI-suggested, which main never reads).

type Entry = { input: string; q: string; responses: Record<string, { explanation: string | null; unmapped: string[] }> }
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "main-responses.json"), "utf8")) as { entries: Entry[] }
const entries = fixture.entries

const MODES = ["smart", "auto"] as const
const KINDS: DbKind[] = ["hits", "none"]

/** A feeling word as the search knows it (after the feeling phrases, "couch lock", collapse). */
function hasFeelingWord(typed: string): boolean {
  return tokenize(applyFeelingPhrases(normalizeQuery(typed))).some((w) => Object.prototype.hasOwnProperty.call(FEELING_SYNONYMS, w))
}

/**
 * The queries (in fixture order) whose explanation or unmapped legitimately differ from main's, in some mode or
 * with some database: every one contains a feeling word (checked below), because only a feeling word may add a
 * feeling note, an applied feeling or the AI-suggested note.
 */
const LEGITIMATELY_DIFFERENT: string[] = [
  "sleepy joe",
  "not relaxed",
  "relaxed for anxiety",
  "relaxed sleepy",
  "couchlock",
  "happy camper",
  "happy camper flower",
  "chill brothers",
  "sleepy joe flower",
  "happy hour",
  "like sleepy joe",
  "like relaxed",
  "relaxed flower",
  "sleepy",
  "relaxed",
  "energetic sativa",
  "calm",
  "relaxing",
  "chill",
  "chill vibes",
  "happy",
  "creative",
  "focused",
  "euphoric",
  "giggly",
  "not sleepy",
  "relaxed flower flower flower flower flower flower flower flower flower flower flower flower flower flower flower flower flower flower flower flower flower flower flower flower flower ",
  "something like sleepy joe",
  "like chill",
  "like energy",
  "something like relaxed gummies",
  "sleep and relaxed",
  "not relaxed flower",
]

let answers: Map<string, Awaited<ReturnType<typeof smartSearch>>>
const key = (input: string, mode: string, kind: string) => `${input}\u0000${mode}/${kind}`

async function ask(input: string, mode: (typeof MODES)[number], kind: DbKind) {
  const { q, typed } = parseSearchQuery({ q: input })
  resetCatalogForTesting()
  setSnapshotForTesting(buildSnapshot(catalogRows() as never))
  return smartSearch({ db: mockDb(kind), store: new MemoryStore(), limits: loadLimits({}) }, { q, typed, limit: 12, mode, ip: "127.0.0.1" })
}

beforeAll(async () => {
  delete process.env.ANTHROPIC_API_KEY
  process.env.AI_FEATURES = "off"
  answers = new Map()
  for (const entry of entries) {
    for (const mode of MODES) for (const kind of KINDS) answers.set(key(entry.input, mode, kind), await ask(entry.input, mode, kind))
  }
})
afterAll(() => {
  setSnapshotForTesting(null)
})

describe("main-responses.json", () => {
  it("pins every parse query plus the review's phrases, in both modes and both database answers", () => {
    expect(entries.length).toBeGreaterThanOrEqual(300)
    const inputs = new Set(entries.map((e) => e.input))
    for (const must of ["sleep gummies", "like sleep", "like sleepy joe", "indica under $40", "pain", "something like sleep"]) {
      expect(inputs.has(must)).toBe(true)
    }
    for (const entry of entries) expect(Object.keys(entry.responses).sort()).toEqual(["auto/hits", "auto/none", "smart/hits", "smart/none"])
  })
})

describe("explanation and unmapped equal main's when the query has no feeling word", () => {
  it("every such query, in every mode, answers exactly what main answered", () => {
    const wrong: string[] = []
    for (const entry of entries) {
      const { typed } = parseSearchQuery({ q: entry.input })
      if (hasFeelingWord(typed)) continue
      for (const mode of MODES) {
        for (const kind of KINDS) {
          const got = answers.get(key(entry.input, mode, kind))!
          const want = entry.responses[`${mode}/${kind}`]
          if (got.explanation !== want.explanation || JSON.stringify(got.unmapped) !== JSON.stringify(want.unmapped)) {
            wrong.push(`${entry.input} [${mode}/${kind}] got ${JSON.stringify([got.explanation, got.unmapped])} want ${JSON.stringify([want.explanation, want.unmapped])}`)
          }
        }
      }
    }
    expect(wrong).toEqual([])
  })

  it.each(["sleep gummies", "like sleep", "something like sleep", "like sleepy joe", "indica under $40", "pain", "sleep indica"])(
    "%s",
    (input) => {
      const entry = entries.find((e) => e.input === input)!
      for (const mode of MODES) {
        for (const kind of KINDS) {
          const got = answers.get(key(input, mode, kind))!
          const want = entry.responses[`${mode}/${kind}`]
          if (hasFeelingWord(parseSearchQuery({ q: input }).typed)) continue
          expect({ explanation: got.explanation, unmapped: got.unmapped }).toEqual(want)
        }
      }
    }
  )

  it("lists exactly the queries that legitimately differ, and each contains a feeling word", () => {
    const differing = entries
      .filter((entry) =>
        MODES.some((mode) =>
          KINDS.some((kind) => {
            const got = answers.get(key(entry.input, mode, kind))!
            const want = entry.responses[`${mode}/${kind}`]
            return got.explanation !== want.explanation || JSON.stringify(got.unmapped) !== JSON.stringify(want.unmapped)
          })
        )
      )
      .map((entry) => entry.input)
    expect(differing).toEqual(LEGITIMATELY_DIFFERENT)
    for (const input of differing) expect(hasFeelingWord(parseSearchQuery({ q: input }).typed)).toBe(true)
  })
})

describe("the AI-suggested note and the feeling wording need a feeling word", () => {
  it("an ordinary smart query over an AI-suggested row says what main says", async () => {
    for (const mode of MODES) {
      const r = await ask("indica under $40", mode, "hits")
      expect(r.explanation).toBe("Showing indica products under $40")
      expect(r.filters.feelings).toEqual([])
    }
  })

  it("an applied feeling over an AI-suggested row still carries the note", async () => {
    const r = await ask("sleepy", "smart", "hits")
    expect(r.filters.feelings).toEqual(["sleepy"])
    expect(r.explanation).toContain("Typical for this strain type. Not lab tested.")
  })

  it("an effect word keeps main's wording, a feeling word the feeling wording", async () => {
    expect((await ask("sleep gummies", "smart", "hits")).explanation).toContain("No effect data yet")
    const r = await ask("sleepy pain", "smart", "none")
    expect(r.explanation).toContain("is not used as a feeling filter")
  })

  it("a nested like fallback names an effect word only when the phrase holds a feeling word", async () => {
    expect((await ask("like sleep", "smart", "none")).unmapped).toEqual([])
    expect((await ask("something like sleep", "smart", "none")).unmapped).toEqual([])
  })
})
