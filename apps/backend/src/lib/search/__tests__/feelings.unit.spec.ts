import { DENIED_FEELINGS } from "../../ai/feelings/schema"
import { HEALTH_CLAIM_TERMS } from "../../ai/listing/health-terms"
import { EFFECT_WORDS, ORDINARY_EFFECT_WORDS, expansionTerms, feelingOfWord, FEELING_SYNONYMS, FILLER_WORDS, HEALTH_INTENT, INTENT_WORDS, lookupCatalogWord, NEGATION_WORDS, sizeOfWord } from "../synonyms"
import { setSnapshotForTesting } from "../catalog"
import { smartSearch } from "../smart-search"
import { MemoryStore } from "../store"
import { loadLimits } from "../rate-limit"
import { buildSnapshot } from "../catalog"
import { discardedQueryTokens, MAX_QUERY_CHARS, normalizeQuery, rawQueryStrays } from "../normalize"
import { parseSearchQuery } from "../http"
import { buildDoc } from "../index-build"
import { buildExplanation } from "../explain"
import { parseOrdinary, parseRules } from "../rules"
import { validateFilters } from "../validate"
import { buildSearchSql } from "../query"
import { emptyFilters } from "../types"
import { lightRows } from "./fixtures"

const rows = lightRows().map((row, i) => ({ ...row, feelings: i === 0 ? ["relaxed", "energetic", "uplifted", "sleepy", "pain", "aroused"] : [] }))
const vocab = buildSnapshot(rows).vocab

/**
 * Round 12: the feeling decision never changes how the rest of the query is searched. A query whose feeling is
 * blocked (or that holds no feeling at all) parses exactly as the ordinary search, as it did before feelings
 * existed: its text, unmapped effect words, brands, tiers and every other filter are untouched. Returns the parse.
 */
function expectOrdinary(query: string, v: typeof vocab = vocab) {
  const parsed = parseRules(query, v)
  const ordinary = parseOrdinary(query, v)
  expect(parsed.filters).toEqual(ordinary.filters)
  expect(parsed.unmapped).toEqual(ordinary.unmapped)
  expect(parsed.sort_candidates).toEqual(ordinary.sort_candidates)
  expect(parsed.similar_text).toBe(ordinary.similar_text)
  expect(parsed.cheaper).toBe(ordinary.cheaper)
  expect(parsed.extracted).toBe(ordinary.extracted)
  expect(parsed.needs_model).toBe(ordinary.needs_model)
  expect(parsed.unknown_words).toEqual(ordinary.unknown_words)
  expect(parsed.filters.feelings).toEqual([])
  return parsed
}

describe("catalog-backed feelings", () => {
  it("indexes only reviewed vocabulary terms, with provenance", () => {
    const doc = buildDoc({ id: "p", title: "Example", effects: ["relaxed", "pain", "aroused", "relaxed"], effects_source: "ai_suggested" } as any)
    expect(doc.feelings).toEqual(["relaxed"])
    expect(doc.effects_source).toBe("ai_suggested")
    expect(vocab.feelings.map((f) => f.value)).toEqual(expect.arrayContaining(["relaxed", "energetic"]))
    expect(vocab.feelings.map((f) => f.value)).not.toEqual(expect.arrayContaining(["pain"]))
  })

  it.each([["relaxed", "relaxed"], ["something to relax", "relaxed"], ["chill", "relaxed"], ["energetic", "energetic"], ["uplifting", "uplifted"], ["sleepy", "sleepy"]])("maps %s to %s only when present", (query, term) => {
    const parsed = parseRules(query, vocab)
    expect(parsed.filters.feelings).toEqual([term])
    expect(parsed.filters.text).toBe("")
    expect(parsed.extracted).toBe(true)
    expect(parsed.unmapped).toEqual([])
    expect(parseRules(query, buildSnapshot(lightRows()).vocab).filters.feelings).toEqual([])
  })

  it.each(["pain", "anxiety", "insomnia", "nausea", "stress", "depression", "help me sleep", "something relaxed for anxiety", "relax to help me sleep"]) ("never makes treatment language a feeling filter: %s", (query) => {
    const parsed = parseRules(query, vocab)
    expect(parsed.filters.feelings).toEqual([])
    expect(parsed.unmapped.length).toBeGreaterThan(0)
  })

  it.each([
    ...DENIED_FEELINGS, "healthy", "healthier", "healthiest", "healthily", "unhealthy", "wellbeing", "wellnesses", "arousal", "sexually",
    "headaches", "migraines", "pains", "painful", "anxious", "anxieties",
    "nauseous", "stresses", "stressful", "depressed", "depressive", "inflammatory",
    "treatments", "treats", "treated", "treating", "relieves", "relieved", "relieving",
    "cures", "cured", "curing", "heals", "healed", "healing", "helped", "helpful",
    "anxiously", "anxiousness", "insomniac", "insomniacs", "nauseated", "nauseating",
    "stressing", "stressfully", "depressions", "depressing", "inflammations",
    "medically", "medicinally", "appetites", "therapeutics", "therapeutically", "therapy", "therapies",
  ])("suppresses the whole feeling query for health form %s and searches the rest as the ordinary search does", (health) => {
    for (const query of [`relaxed for ${health}`, `${health} something to chill`]) {
      const parsed = expectOrdinary(query)
      expect(parsed.feelings_blocked).toBe(true)
      const sql = buildSearchSql({ tokens: [], filters: validateFilters(parsed.filters, vocab).filters, sort: "relevance", limit: 12 })
      expect(sql.sql).not.toContain("d.feelings &&")
    }
  })

  it.each(["well-being", "well being"])("suppresses spaced health language %s", (health) => {
    for (const query of [`relaxed for ${health}`, `${health} something to chill`]) {
      const parsed = expectOrdinary(query)
      expect(parsed.feelings_blocked).toBe(true)
      // The ordinary search keeps the words as typed (main's text); only the decision reads the phrase as one word.
      expect(parsed.filters.text).toBe("well being")
    }
  })

  it.each(["painting", "headway", "curated", "helper"])("does not mistake unrelated words for health inflections: %s", (word) => {
    // Not a health word (HEALTH_INTENT is false) but also not a catalog word: the shape rule blocks the feeling.
    expect(HEALTH_INTENT.test(word)).toBe(false)
    expect(parseRules(`relaxed ${word}`, vocab).filters.feelings).toEqual([])
  })

  it("validates feeling values and uses a bound overlap filter", () => {
    const { filters, dropped } = validateFilters({ feelings: ["relaxed", "pain", "happy"] }, vocab)
    expect(filters.feelings).toEqual(["relaxed"])
    expect(dropped).toEqual(["feelings:pain", "feelings:happy"])
    const sql = buildSearchSql({ tokens: [], filters, sort: "relevance", limit: 12 })
    expect(sql.sql).toContain("d.feelings && ?::text[]")
    expect(sql.bindings).toContain('{"relaxed"}')
  })

  it("describes saved feelings and labels any AI-suggested hit honestly", () => {
    const input = { filters: { ...emptyFilters(), feelings: ["relaxed"] }, vocab, potency_requested: false, potency_applied: false, unmapped: [], similar_title: null, cheaper: false, relaxed: [] }
    expect(buildExplanation({ ...input, ai_suggested_feelings: true })).toContain("Typical for this strain type. Not lab tested.")
    expect(buildExplanation(input)).toContain("feeling: relaxed")
    expect(buildExplanation(input)).not.toContain("Not lab tested")
  })
})

it("applies feeling filters without AI and labels AI provenance from any returned hit", async () => {
  setSnapshotForTesting(buildSnapshot(rows))
  const raw = jest.fn(async (_sql: string) => ({ rows: [{ ...rows[0], effects_source: "ai_suggested", total_n: 1, thc_n: 0 }] }))
  try {
    const result = await smartSearch({ db: { raw }, store: new MemoryStore(), limits: loadLimits({}) }, { q: "something to relax", limit: 12, mode: "auto", ip: "127.0.0.1" })
    expect(result.filters.feelings).toEqual(["relaxed"])
    expect(result.parser).toBe("rules")
    expect(result.explanation).toContain("Typical for this strain type. Not lab tested.")
    expect(raw.mock.calls[0][0]).toContain("d.feelings &&")
    expect(result.hits[0]).not.toHaveProperty("effects_source")
  } finally {
    setSnapshotForTesting(null)
  }
})

it("does not claim the whole catalog lacks effect data for unsupported health requests beside a feeling word", () => {
  const explanation = buildExplanation({ filters: emptyFilters(), vocab, potency_requested: false, potency_applied: false, unmapped: ["pain"], similar_title: null, cheaper: false, relaxed: [], feeling_word: true })
  expect(explanation).toContain('"pain" is not used as a feeling filter')
  expect(explanation).not.toContain("No effect data yet")
})

it("keeps the original wording for an effect word when the query holds no feeling word", () => {
  const explanation = buildExplanation({ filters: emptyFilters(), vocab, potency_requested: false, potency_applied: false, unmapped: ["pain"], similar_title: null, cheaper: false, relaxed: [] })
  expect(explanation).toBe('No effect data yet, so "pain" is not used as a filter; showing products')
})

describe("health vocabulary shared with listing compliance", () => {
  // Expand "stress(?:ed|ful)?" style fragments into concrete words (one level of alternation, optional trailing ?).
  const expand = (fragment: string): string[] => {
    const m = /^([^(]*)(?:\(\?:([^)]*)\))?(\??)$/.exec(fragment)
    if (!m) return [fragment]
    const [, base, alts, opt] = m
    const bases = base.endsWith("s?") || /\w\?$/.test(base) ? [base.slice(0, -2), base.slice(0, -1).replace("?", "")] : [base]
    const out = new Set<string>()
    for (const b of bases) {
      if (!alts) out.add(b)
      else {
        if (opt) out.add(b)
        for (const a of alts.split("|")) out.add(b + a)
      }
    }
    return [...out].filter(Boolean)
  }
  const overlap = new Set(Object.keys(FEELING_SYNONYMS))
  const words = HEALTH_CLAIM_TERMS.flatMap(expand).filter((w) => !overlap.has(w))

  it("covers every word of the compliance health list (derived, not hand typed)", () => {
    expect(words.length).toBeGreaterThan(40)
    for (const w of words) expect(HEALTH_INTENT.test(w)).toBe(true)
  })

  it.each(["arthritis", "ptsd", "aches", "medicine", "medication", "symptoms", "seizures", "remedy", "recovery", "soothe", "sex", "sexy", "mood", "cancer", "adhd", "cramps", "spasms", "sleepless", "benefits", "restorative"])(
    "suppresses feelings in both query orders for %s", (health) => {
      for (const query of [`relaxed for ${health}`, `${health} something to chill`]) {
        const parsed = expectOrdinary(query)
        expect(parsed.feelings_blocked).toBe(true)
        // The health word is only a reason not to apply a feeling: the ordinary search keeps it as it always did
        // (set aside as unmapped when it is an old effect word, an ordinary word of the text otherwise).
        if (ORDINARY_EFFECT_WORDS.has(health)) expect(parsed.unmapped).toContain(health)
        else expect(parsed.filters.text.split(" ")).toContain(health)
      }
    })

  it("keeps feelings that overlap the compliance list usable", () => {
    for (const f of ["sleepy", "calm", "focused"]) expect(HEALTH_INTENT.test(f)).toBe(false)
  })
})

describe("feelings need a clean query shape (no word list)", () => {
  // None of these are in HEALTH_INTENT: the shape rule must catch them.
  const outside = ["sore", "soreness", "aching", "hurts", "tired", "fatigue", "exhausted", "sedation", "vomit", "trauma", "chronic",
    "withdrawal", "addiction", "detox", "tumor", "glaucoma", "coping", "lonely", "sad", "zzqxv"]

  it.each(outside)("an unknown word %s beside a feeling blocks the feeling and stays in the ordinary text search", (word) => {
    for (const query of [`relaxed for ${word}`, `${word} something to chill`, `relaxed for chronic ${word}`]) {
      const parsed = expectOrdinary(query)
      expect(parsed.feelings_blocked).toBe(true)
      expect(parsed.filters.text.split(" ")).toContain(word)
    }
  })

  it("keeps a clean feeling query, with catalog words, sizes and prices, as a feeling filter", () => {
    const parsed = parseRules("something relaxed under $40 in stock", vocab)
    expect(parsed.filters.feelings).toEqual(["relaxed"])
    expect(parsed.feelings_blocked).toBe(false)
  })
})

describe("the clean shape covers the whole query, including a 'like X' phrase", () => {
  const outside = ["sore", "soreness", "tired", "fatigue", "chronic", "withdrawal", "tumor", "lonely", "sad", "zzqxv"]

  it.each(outside)("an unknown word %s before a like phrase blocks a feeling inside the phrase", (word) => {
    for (const query of [`${word} like relaxed`, `${word} something like relaxed`, `${word} muscles similar to chill`]) {
      const parsed = expectOrdinary(query)
      expect(parsed.feelings_blocked).toBe(true)
      expect(parsed.filters.text.split(" ")).toContain(word)
    }
  })

  it("an unknown word inside the phrase blocks an outer feeling", () => {
    const parsed = expectOrdinary("relaxed like zzqxv")
    expect(parsed.feelings_blocked).toBe(true)
    expect(parsed.unmapped).toEqual(["relaxed"])
    expect(parsed.similar_text).toBe("zzqxv")
  })

  it("keeps a clean like phrase with a feeling", () => {
    for (const query of ["something like relaxed", "for me something like relaxed", "under $40 like relaxed"]) {
      expect(parseRules(query, vocab).feelings_blocked).toBe(false)
    }
  })

  it("does not block a like phrase that has no feeling, so ordinary name searches keep their words", () => {
    const parsed = parseRules("zzqxv like wedding cake", vocab)
    expect(parsed.feelings_blocked).toBe(false)
    expect(parsed.unmapped).toEqual([])
  })
})

describe("the catalog-word test is not a loophole", () => {
  const withWords = (...extra: string[]) => ({ ...vocab, words: new Set([...vocab.words, ...extra]) })

  it.each(["ms", "ra", "ed", "uc", "ad", "ocd"])("a short condition acronym %s is a stray word", (acronym) => {
    const parsed = expectOrdinary(`relaxed for ${acronym}`)
    expect(parsed.feelings_blocked).toBe(true)
  })

  it("a symptom-form catalog word does not count as a catalog word", () => {
    const v = withWords("pain", "painful", "headaches", "anxiety", "treatment", "healing")
    for (const word of ["pain", "painful", "headaches", "anxiety", "treatment", "healing"]) {
      const parsed = expectOrdinary(`relaxed for ${word}`, v)
      expect(parsed.feelings_blocked).toBe(true)
    }
  })

  it("a plural of a short catalog word is not accepted by stripping letters", () => {
    const parsed = expectOrdinary("relaxed for sads", withWords("sad"))
    expect(parsed.feelings_blocked).toBe(true)
    expect(parsed.filters.text).toBe("sads")
  })

  it("still accepts filter words the query consumes, numbers and stop words", () => {
    // Round 10: a catalog word is clean only as part of a filter this query applies (no more loose catalog words).
    for (const query of ["relaxed flowers", "relaxed jeeter", "relaxed for me to", "relaxed 3.5g under $40"]) {
      expect(parseRules(query, vocab).feelings_blocked).toBe(false)
    }
  })
})

describe("a product-title word is not a filter word", () => {
  it("title-only words beside a feeling block it, even when the product carries that feeling", () => {
    const extra = { ...lightRows([{ id: "px", title: "Chronic Kush", category: "flower", categoryName: "Flower" }])[0], feelings: ["relaxed"] }
    const v = buildSnapshot([...rows, extra]).vocab
    for (const query of ["relaxed chronic", "chronic relaxed", "something like relaxed chronic", "relaxed wedding cake"]) {
      const parsed = parseRules(query, v)
      expect(parsed.feelings_blocked).toBe(true)
      expect(parsed.filters.feelings).toEqual([])
    }
  })

  it("a title that is itself a negation word cannot clear that word", () => {
    const extra = { ...lightRows([{ id: "px", title: "Not Your Average Kush", category: "flower", categoryName: "Flower" }])[0], feelings: ["relaxed"] }
    const v = buildSnapshot([...rows, extra]).vocab
    for (const query of ["not relaxed", "relaxed not average", "without relaxed"]) {
      expect(parseRules(query, v).feelings_blocked).toBe(true)
    }
  })

  it("filter words (category, subcategory, brand) stay clean without any product feeling", () => {
    for (const query of ["relaxed flower", "relaxed jeeter", "relaxed gummy", "relaxed pacific stone"]) {
      expect(parseRules(query, vocab).feelings_blocked).toBe(false)
    }
  })
})

describe("no word is dropped before the shape check", () => {
  const clean6 = "relaxed for the flower jeeter in"

  it.each(["sore", "zzqxv", "chronic", "soreness"])("a stray word %s after the sixth word of a like phrase blocks the feeling inside it", (word) => {
    for (const query of [
      `something like ${clean6} ${word}`,
      `something like ${clean6} ${word} muscles`,
      `something like ${clean6} flower jeeter ${word}`,
    ]) {
      const parsed = expectOrdinary(query)
      expect(parsed.feelings_blocked).toBe(true)
    }
  })

  it("the review scenario: sore muscles after six clean phrase words blocks the feeling and changes nothing else", () => {
    const parsed = expectOrdinary("something like relaxed for the flower jeeter in sore muscles")
    expect(parsed.feelings_blocked).toBe(true)
  })

  it.each(["sore", "zzqxv"])("a stray word %s after the sixth word of a like phrase blocks an outer feeling", (word) => {
    const parsed = expectOrdinary(`relaxed something like jeeter flower gummy jeeter flower gummy ${word}`)
    expect(parsed.feelings_blocked).toBe(true)
    expect(parsed.unmapped).toEqual(["relaxed"])
  })

  describe("class sweep: an unknown word at every position of a long query", () => {
    const words = ["relaxed", "flower", "for", "the", "jeeter", "gummy", "in", "vapes", "pods", "flower", "jeeter", "gummy"]
    const shapes: Array<[string, (w: string[]) => string]> = [
      ["outer feeling", (w) => w.join(" ")],
      ["feeling in a like phrase", (w) => `something like ${w.join(" ")}`],
      ["outer feeling before a like phrase", (w) => `relaxed something like ${w.filter((x) => x !== "relaxed").join(" ")}`],
    ]

    it.each(shapes)("the clean baseline keeps the feeling (%s)", (_name, build) => {
      expect(parseRules(build(words), vocab).feelings_blocked).toBe(false)
    })

    it.each(shapes)("blocks the feeling wherever the unknown word sits (%s)", (_name, build) => {
      for (let i = 0; i <= words.length; i++) {
        const withStray = [...words.slice(0, i), "zzqxv", ...words.slice(i)]
        const parsed = parseRules(build(withStray), vocab)
        expect({ i, blocked: parsed.feelings_blocked }).toEqual({ i, blocked: true })
        expectOrdinary(build(withStray))
      }
    })
  })

  it("keeps a long clean like phrase with a feeling", () => {
    const parsed = parseRules(`something like ${clean6} flower jeeter gummy`, vocab)
    expect(parsed.feelings_blocked).toBe(false)
    expect(parsed.unmapped).toEqual([])
  })

  it("still looks up only the first six words as the product name", () => {
    const parsed = parseRules(`something like ${clean6} flower jeeter`, vocab)
    expect(parsed.similar_text).toBe(clean6)
  })

  it("a word cut off by the query length cap is judged too", () => {
    const query = `relaxed ${"and ".repeat(40)}sore`
    expect(discardedQueryTokens(query)).toContain("sore")
    const parsed = expectOrdinary(query)
    expect(parsed.feelings_blocked).toBe(true)
  })

  it("a health word past the length cap suppresses the feeling too", () => {
    const parsed = expectOrdinary(`relaxed ${"and ".repeat(40)}anxiety`)
    expect(parsed.feelings_blocked).toBe(true)
  })

  it("a word cut in half by the cap is judged whole", () => {
    // the cap keeps only "so" of "sore", a stop word that looks clean
    const query = `relaxed ${"and ".repeat(27)}i sore`
    expect(discardedQueryTokens(query)).toContain("sore")
    const parsed = expectOrdinary(query)
    expect(parsed.feelings_blocked).toBe(true)
  })

  it("a query within the cap discards nothing", () => {
    expect(discardedQueryTokens("something relaxed under $40 in stock")).toEqual([])
    expect(parseRules("something relaxed under $40 in stock", vocab).feelings_blocked).toBe(false)
  })
})

describe("round 8: the shape check is an allow-list (negation, comparison, intent and glue words block)", () => {
  // The only connectors that may sit beside a feeling, copied from the owner's direction (not imported, so a
  // widened list in the code cannot silently widen this test).
  const ALLOWED = new Set(["and", "or", "for", "with", "a", "an", "the", "some", "something", "anything", "me", "i", "want", "need",
    "show", "find", "looking", "like", "similar", "to", "in", "im"])
  const blockedFor = (query: string) => ({ query, blocked: parseRules(query, vocab).feelings_blocked })

  it.each([
    "something not relaxed", "not relaxed", "without relaxed", "no relaxed", "less energetic", "relaxed not sleepy",
    "energetic but not sleepy", "something like relaxed but not flower", "never relaxed", "anything except relaxed",
    "relaxed unless sleepy", "non relaxed", "more relaxed than energetic", "relaxed instead of energetic",
    "dont want relaxed", "cant be relaxed", "isnt relaxed", "relaxed only", "just relaxed",
  ])("%s applies no feeling filter and searches as the ordinary search", (query) => {
    const parsed = expectOrdinary(query)
    expect(parsed.feelings_blocked).toBe(true)
  })

  it("sets the effect words aside as the ordinary search does and adds no word of its own", () => {
    const parsed = expectOrdinary("relaxed not sleepy")
    expect(parsed.unmapped).toEqual(["relaxed", "sleepy"])
    expect(parsed.filters.text).toBe("")
  })

  it("the words that introduce a like phrase are judged too", () => {
    for (const query of ["relaxed instead of flower", "reminds me of relaxed", "relaxed alternative to flower", "a bit like relaxed", "more like relaxed"]) {
      expect(blockedFor(query)).toEqual({ query, blocked: true })
    }
    for (const query of ["something like relaxed", "similar to relaxed", "a relaxed gummy like flower"]) {
      expect(blockedFor(query)).toEqual({ query, blocked: false })
    }
  })

  it("keeps the allowed shapes", () => {
    for (const query of [
      "i want something relaxed", "show me relaxed flower", "find me a relaxed gummy", "looking for relaxed flower",
      "i need anything relaxed with jeeter", "relaxed and energetic flower or gummy in stock",
      "something relaxed under $40", "cheap relaxed flower", "relaxed 3.5g", "relaxed indica flower",
    ]) {
      expect(blockedFor(query)).toEqual({ query, blocked: false })
    }
  })

  describe("class sweep: every word of every connector, intent, glue and filler list", () => {
    // GLUE_WORDS, INTENT_FILLER and MODEL_NEUTRAL are private constants of rules.ts: read their words from the source.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const source: string = require("fs").readFileSync(require("path").join(__dirname, "..", "rules.ts"), "utf8")
    const listFrom = (name: string): string[] => {
      const m = new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\)`).exec(source)
      return m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : []
    }
    const glue = listFrom("GLUE_WORDS")
    const intentFiller = listFrom("INTENT_FILLER")
    const modelNeutral = listFrom("MODEL_NEUTRAL")
    const shortWords = [
      "a", "i", "u", "g", "x", "an", "am", "as", "at", "be", "by", "do", "go", "if", "im", "in", "is", "it", "me",
      "my", "no", "of", "on", "or", "so", "to", "up", "us", "we", "vs", "oz", "lb", "ml", "mg",
    ]
    const negations = ["not", "no", "without", "never", "less", "than", "except", "unless", "non", "nor", "neither", "dont", "cant", "wont", "isnt", "nothing", "none", "avoid", "minus", "free"]
    const everyWord = [...new Set([...INTENT_WORDS, ...FILLER_WORDS, ...glue, ...intentFiller, ...modelNeutral, ...shortWords, ...negations])]

    const FILTER_WORDS = new Set(["oz", "lb", "cheaper"])

    it("a size or sort filter word beside a feeling is a filter, not a stray word", () => {
      for (const w of FILTER_WORDS) expect(blockedFor(`relaxed ${w} flower`)).toEqual({ query: `relaxed ${w} flower`, blocked: false })
    })

    it("recovers the lists it sweeps (guards the source reader)", () => {
      expect(glue.length).toBeGreaterThan(15)
      expect(modelNeutral.length).toBeGreaterThan(10)
      expect(intentFiller).toContain("with")
      expect(everyWord.length).toBeGreaterThan(100)
    })

    it("blocks every word that is not allow-listed, in every position beside a feeling", () => {
      const failures: string[] = []
      for (const w of everyWord) {
        // words the parser turns into a size or sort FILTER ("oz", "lb", "cheaper") are filters, not strays
        if (ALLOWED.has(w) || FILTER_WORDS.has(w)) continue
        for (const query of [`relaxed ${w} flower`, `${w} relaxed`, `relaxed ${w}`, `something like relaxed ${w} flower`, `relaxed something like ${w} flower`, `${w} something like relaxed`]) {
          if (!parseRules(query, vocab).feelings_blocked) failures.push(query)
        }
      }
      expect(failures).toEqual([])
    })

    it("keeps every allow-listed connector clean beside a feeling", () => {
      for (const w of ALLOWED) {
        // "like", "similar" and a trailing "to" start a name lookup and need a name after them
        const queries = ["like", "similar"].includes(w) ? [`relaxed ${w} flower`] : [`relaxed ${w} flower`, `${w} relaxed flower`]
        for (const query of queries) expect(blockedFor(query)).toEqual({ query, blocked: false })
      }
    })

    it("blocks every effect, health and unknown word the same way", () => {
      for (const w of [...EFFECT_WORDS, "zzqxv"]) {
        if (FEELING_SYNONYMS[w]) continue
        const parsed = parseRules(`relaxed ${w}`, vocab)
        expect({ w, blocked: parsed.feelings_blocked, feelings: parsed.filters.feelings }).toEqual({ w, blocked: true, feelings: [] })
      }
    })
  })
})

describe("round 9: the RAW query must be clean (symbols, other scripts and emoji block a feeling)", () => {
  const blocked = (query: string, v = vocab) => {
    const parsed = parseRules(query, v)
    return { query, blocked: parsed.feelings_blocked, feelings: parsed.filters.feelings }
  }

  it.each(["relaxed -sleepy", "!relaxed", "relaxed ~sleepy", "🚫sleepy relaxed", "не relaxed", "relaxed ≠ sleepy", "relaxed +sleepy", "relaxed !sleepy", "-relaxed"])(
    "%s applies no feeling and reports the offending word",
    (query) => {
      const parsed = expectOrdinary(query)
      expect(parsed.feelings_blocked).toBe(true)
      // The raw characters are only a reason to block the feeling (and are named in shape_stray).
      expect(parsed.shape_stray.length).toBeGreaterThan(0)
    }
  )

  it("a rejected raw word is a reason to block the feeling and the folded word is searched as the ordinary text", () => {
    const parsed = expectOrdinary("relaxed -kush")
    expect(parsed.feelings_blocked).toBe(true)
    expect(parsed.shape_stray).toContain("-kush")
    expect(parsed.filters.text).toBe("kush")
  })

  describe("sweep over symbols and scripts, in every position", () => {
    const symbols = [
      ...'!"#()*+:;<=>?@[\\]^_`{|}~', "-", "--", "\u2014", "\u2013", "\u2212", "“", "”", "…", "™", "©", "®", "≠", "≈", "¬", "×", "½", "€", "£",
      "é", "ñ", "ß", "ø", "ж", "не", "中", "日本", "한", "العربية", "עברית", "ไทย", "😀", "🚫", "❌", "⛔", " ", "​", "‍", "‮",
      "́", "ｒｅｌａｘｅｄ", "ﬁ", "\u0000", "\u001f",
    ]
    const forms: Array<[string, (c: string) => string]> = [
      ["trailing word", (c) => `relaxed ${c}`],
      ["leading word", (c) => `${c} relaxed`],
      ["glued after", (c) => `relaxed${c}`],
      ["glued before", (c) => `${c}relaxed`],
      ["glued to a second word", (c) => `relaxed ${c}sleepy`],
      ["inside a like phrase", (c) => `something like relaxed ${c}`],
      ["before a like phrase", (c) => `${c} something like relaxed`],
      ["past the length cap", (c) => `relaxed ${"and ".repeat(40)}${c}`],
    ]

    it.each(forms)("blocks the feeling for every symbol (%s)", (name, build) => {
      const failures: string[] = []
      for (const c of symbols) {
        const r = blocked(build(c))
        // Glued to the feeling word, a compatibility letter changes the word itself ("relaxed" + "™" folds to
        // "relaxedtm"): then the query holds no feeling at all, and none may be applied.
        const glued = name.startsWith("glued") && r.feelings.length === 0
        if (r.feelings.length > 0 || (!r.blocked && !glued)) failures.push(JSON.stringify(r.query))
      }
      expect(failures).toEqual([])
    })

    it("reports a bounded, printable label", () => {
      const strays = rawQueryStrays(`relaxed \u0000${"é".repeat(500)} ​`)
      expect(strays.map((s) => s.label)).toEqual(["é".repeat(24), "symbol"])
      expect(rawQueryStrays(Array.from({ length: 50 }, (_, i) => `x${i}!`).join(" "))).toHaveLength(8)
    })
  })

  it("keeps a query made only of letters, digits, spaces and . / $ % ' and inner hyphens", () => {
    for (const query of [
      "pre-roll relaxed", "relaxed pre-rolls", "relaxed 3.5g under $40", "relaxed 1/8 flower", "relaxed $20 flower",
      "relaxed flower's", "relaxed   flower", "  relaxed flower  ", "relaxed\tflower", "RELAXED Flower",
    ]) {
      expect(blocked(query)).toEqual({ query, blocked: false, feelings: ["relaxed"] })
    }
    // The "%" character itself is clean; "20%" blocks as a number no filter used (round 11), not as a raw stray.
    expect(rawQueryStrays("relaxed 20% flower")).toEqual([])
    expect(blocked("relaxed 20% flower").blocked).toBe(true)
  })

  it("an edge hyphen, a doubled hyphen and a hyphen beside a symbol are not inner hyphens", () => {
    for (const query of ["relaxed flower-", "relaxed -flower", "relaxed pre--roll", "relaxed a- b", "relaxed 3.5g -"]) {
      expect(blocked(query).blocked).toBe(true)
    }
  })

  it("a query without a feeling is not affected by symbols (name searches keep working)", () => {
    for (const query of ["pre-roll -kush", "wedding cake 🚫", "stiiizy™", "café", "жeleto"]) {
      expect(parseRules(query, vocab).feelings_blocked).toBe(false)
    }
  })

  it("well-being stays suppressed as health language and pre-roll stays clean", () => {
    expect(parseRules("relaxed well-being", vocab).filters.feelings).toEqual([])
    expect(parseRules("pre-roll relaxed", vocab).feelings_blocked).toBe(false)
  })
})

describe("round 9: catalog context words never include structure words", () => {
  const catalogWith = (extra: Record<string, unknown>) => {
    const base = lightRows()
    const added = { ...lightRows([{ id: "px", title: "Plain Kush", category: "flower", categoryName: "Flower" }])[0], feelings: ["relaxed"], ...extra }
    return buildSnapshot([...base.map((r, i) => ({ ...r, feelings: i === 0 ? ["relaxed", "sleepy"] : [] })), added]).vocab
  }
  const blockedIn = (query: string, v: typeof vocab) => {
    const parsed = parseRules(query, v)
    return { query, blocked: parsed.feelings_blocked, feelings: parsed.filters.feelings }
  }
  const structure = ["not", "no", "less", "but", "than", "without", "never", "instead", "party", "good", "gift", "free", "non"]

  it.each(structure)("a brand, category handle, subcategory and line made of %s cannot clean that word", (word) => {
    const v = catalogWith({
      brand: `${word} Your Average`,
      brand_slugs: [`${word}-your-average`],
      brand_names: [`${word} Your Average`],
      brand_text: `${word} your average`,
      category_handles: [`${word}-flower`],
      category_names: [`${word} Flower`],
      subcategory: `${word}-extra`,
      product_type: `${word} Line`,
      product_type_slug: `${word}-line`,
    })
    for (const query of [`relaxed ${word} sleepy`, `${word} relaxed`, `relaxed ${word}`, `relaxed ${word} extra`, `relaxed ${word} line`, `relaxed ${word} your average`]) {
      expect(blockedIn(query, v)).toEqual({ query, blocked: true, feelings: [] })
    }
  })

  it("the brand phrase itself cannot carry a negation word either", () => {
    const v = catalogWith({ brand: "No Cap", brand_slugs: ["no-cap"], brand_names: ["No Cap"], brand_text: "no cap" })
    expect(blockedIn("relaxed no cap", v).blocked).toBe(true)
    expect(blockedIn("not relaxed", v).blocked).toBe(true)
  })

  it("a short catalog word (3 letters or fewer) is not a clean word unless allow-listed", () => {
    const v = catalogWith({ brand: "Zen Cap", brand_slugs: ["zen-cap"], brand_names: ["Zen Cap"], brand_text: "zen cap", product_type: "Oil Pen", product_type_slug: "oil-pen" })
    for (const query of ["relaxed zen", "relaxed cap", "relaxed oil"]) expect(blockedIn(query, v).blocked).toBe(true)
    expect(blockedIn("relaxed in", v).blocked).toBe(false)
  })

  it("longer words of a brand the query names are still clean", () => {
    const v = catalogWith({ brand: "Zenith Labs", brand_slugs: ["zenith-labs"], brand_names: ["Zenith Labs"], brand_text: "zenith labs" })
    expect(blockedIn("relaxed zenith labs", v).blocked).toBe(false)
  })

  it("covers every negation word the review named", () => {
    expect(NEGATION_WORDS.size).toBeGreaterThan(40)
    for (const word of ["not", "no", "without", "never", "less", "than", "except", "unless", "non", "nor", "neither", "dont", "cant", "wont", "isnt", "nothing", "none", "avoid", "minus", "free"]) {
      expect(NEGATION_WORDS.has(word)).toBe(true)
    }
  })
})

describe("round 9: an effect word absent from the catalog blocks like any stray word", () => {
  const present = (feeling: string) => vocab.feelings.some((f) => f.value === feeling && f.count > 0)
  const absent = Object.entries(FEELING_SYNONYMS).filter(([, feeling]) => !present(feeling)).map(([word]) => word)

  it("the sweep covers the absent feelings", () => {
    expect(absent).toEqual(expect.arrayContaining(["happy", "euphoric", "calm", "creative", "focused", "hungry", "couchlock"]))
  })

  it.each(["relaxed happy", "happy relaxed", "relaxed and happy", "something relaxed or euphoric", "relaxed calm flower", "relaxed hungry", "something like relaxed happy", "relaxed something like happy"])(
    "%s applies no feeling",
    (query) => {
      const parsed = expectOrdinary(query)
      expect(parsed.feelings_blocked).toBe(true)
    }
  )

  it("the absent effect word is set aside as unmapped by the ordinary search", () => {
    expect(expectOrdinary("relaxed happy").unmapped).toEqual(["relaxed", "happy"])
    expect(expectOrdinary("something like relaxed happy").similar_text).toBe("relaxed happy")
  })

  it("every absent feeling word and every other effect word blocks a present feeling", () => {
    const failures: string[] = []
    for (const w of new Set([...absent, ...EFFECT_WORDS])) {
      const feeling = FEELING_SYNONYMS[w]
      if (feeling && present(feeling)) continue
      for (const query of [`relaxed ${w}`, `${w} relaxed`, `relaxed ${w} flower`, `something like relaxed ${w}`]) {
        const parsed = parseRules(query, vocab)
        const ordinary = parseOrdinary(query, vocab)
        const same = JSON.stringify([parsed.filters, parsed.unmapped]) === JSON.stringify([ordinary.filters, ordinary.unmapped])
        if (!parsed.feelings_blocked || parsed.filters.feelings.length > 0 || !same) failures.push(query)
      }
    }
    expect(failures).toEqual([])
  })

  it("an absent feeling alone is unmapped as before and not blocked", () => {
    const parsed = parseRules("happy", vocab)
    expect(parsed.filters.feelings).toEqual([])
    expect(parsed.unmapped).toEqual(["happy"])
    expect(parsed.feelings_blocked).toBe(false)
  })

  it("two feelings that are both in the catalog stay applied", () => {
    expect(parseRules("relaxed energetic", vocab).filters.feelings).toEqual(["relaxed", "energetic"])
  })
})

describe("round 9b: & , and curly apostrophes are clean raw characters", () => {
  const run = (query: string) => {
    const parsed = parseRules(query, vocab)
    return { query, blocked: parsed.feelings_blocked, feelings: parsed.filters.feelings }
  }

  it.each(["relaxed & energetic", "relaxed, energetic", "relaxed&energetic", "relaxed,energetic", "i\u2019m looking for relaxed", "i\u2018m looking for relaxed", "i'm looking for relaxed", "relaxed flower\u2019s"])(
    "%s applies the feeling",
    (query) => {
      const r = run(query)
      expect(r.blocked).toBe(false)
      expect(r.feelings.length).toBeGreaterThan(0)
    }
  )

  it("& and , fold like 'and' and a space", () => {
    expect(run("relaxed & energetic").feelings).toEqual(["relaxed", "energetic"])
    expect(run("relaxed, energetic").feelings).toEqual(["relaxed", "energetic"])
  })

  it.each(["relaxed &! sleepy", "relaxed ,-sleepy", "relaxed & -sleepy", "relaxed, caf\u00e9", "relaxed &\u2260 sleepy", "relaxed \u201csleepy\u201d"])(
    "%s still blocks",
    (query) => {
      expect(run(query)).toEqual({ query, blocked: true, feelings: [] })
    }
  )
})

describe("round 10: a query longer than the matching cap is not checked, so no feeling is applied", () => {
  const head = "flower ".repeat(15) + "relaxed" // 112 characters: clean, and the feeling sits before the cap
  const run = async (q: string) => {
    setSnapshotForTesting(buildSnapshot(rows))
    const raw = jest.fn(async (_sql: string) => ({ rows: [{ ...rows[0], meta_text: "", total_n: 1, thc_n: 0 }] }))
    try {
      // The same step the route takes: the text the parser sees is what parseSearchQuery hands over.
      const parsed = parseSearchQuery({ q, mode: "auto" })
      const result = await smartSearch({ db: { raw }, store: new MemoryStore(), limits: loadLimits({}) }, { ...parsed, ip: "127.0.0.1" })
      return { parsed, result, sql: raw.mock.calls.map((c) => String(c[0])).join("\n") }
    } finally {
      setSnapshotForTesting(null)
    }
  }

  it("the route hands the parser far more than the matching cap", () => {
    expect(head.length).toBeLessThan(MAX_QUERY_CHARS)
    // `typed` is what the feeling decision reads; `q` stays the first MAX_QUERY_CHARS characters, as it always was.
    expect(parseSearchQuery({ q: `${head} ${"and ".repeat(500)}` }).typed.length).toBeLessThanOrEqual(960)
    expect(parseSearchQuery({ q: `${head} ${"and ".repeat(500)}` }).typed.length).toBeGreaterThan(900)
    expect(parseSearchQuery({ q: `${head} ${"and ".repeat(500)}` }).q.length).toBe(MAX_QUERY_CHARS)
    expect(parseSearchQuery({ q: `${head} but not sleepy` }).typed).toBe(`${head} but not sleepy`)
  })

  it("the head alone is clean and keeps the feeling", async () => {
    const { result, sql } = await run(head)
    expect(result.filters.feelings).toEqual(["relaxed"])
    expect(sql).toContain("d.feelings &&")
    expect(result.explanation).not.toMatch(/too long/i)
  })

  it.each(["but not sleepy", "!sleepy", "не sleepy", "-sleepy", "without sleepy", "never sleepy", "zzqxv", "and and and"])(
    "a tail past the cap (%s) blocks the feeling and says the query is too long to check",
    async (tail) => {
      const q = `${head} and and and and ${tail}`
      expect(q.length - tail.length).toBeGreaterThan(MAX_QUERY_CHARS)
      const { result, sql } = await run(q)
      expect(result.filters.feelings).toEqual([])
      expect(sql).not.toContain("d.feelings &&")
      expect(result.explanation).toMatch(/query too long to check/i)
      expect(result.unmapped).toContain("relaxed")
    }
  )

  it("a negation placed just before and just after the cap is never missed", async () => {
    for (let pad = 100; pad <= 130; pad++) {
      const q = `${"flower ".repeat(20).slice(0, pad)} relaxed but not sleepy`.trim()
      const { result } = await run(q)
      expect({ pad, feelings: result.filters.feelings }).toEqual({ pad, feelings: [] })
    }
  })

  it("class sweep: the feeling is applied exactly when the query fits the cap, at every length", () => {
    const failures: string[] = []
    for (let len = 8; len <= 1500; len += 1) {
      const typed = ("relaxed " + "and ".repeat(400)).slice(0, len)
      const parsed = parseRules(parseSearchQuery({ q: typed }).typed, vocab)
      const fits = typed.trim().length <= MAX_QUERY_CHARS
      if (parsed.feelings_blocked === fits || parsed.query_too_long === fits) failures.push(`${len}`)
    }
    expect(failures).toEqual([])
  })

  it("a huge query is cut to a bounded size and still blocks the feeling", async () => {
    const { parsed, result } = await run(`${head} ${"and ".repeat(5000)}`)
    expect(parsed.typed.length).toBeLessThanOrEqual(960)
    expect(parsed.q.length).toBe(MAX_QUERY_CHARS)
    expect(result.filters.feelings).toEqual([])
    expect(result.explanation).toMatch(/query too long to check/i)
  })

  it("a feeling inside a like phrase of a long query is not applied either", async () => {
    const { result, sql } = await run(`something like relaxed ${"and ".repeat(40)}`)
    expect(result.filters.feelings).toEqual([])
    expect(sql).not.toContain("d.feelings &&")
    expect(result.explanation).toMatch(/query too long to check/i)
  })

  it("a long query without a feeling is unaffected", async () => {
    const q = "flower ".repeat(30).trim()
    const { result } = await run(q)
    expect(result.explanation ?? "").not.toMatch(/too long/i)
    expect(result.unmapped).toEqual([])
    expect(parseRules(q, vocab).query_too_long).toBe(false)
  })

  it("the explanation names the length problem", () => {
    const input = { filters: emptyFilters(), vocab, potency_requested: false, potency_applied: false, unmapped: ["relaxed"], similar_title: null, cheaper: false, relaxed: [] }
    expect(buildExplanation({ ...input, query_too_long: true })).toMatch(/query too long to check/i)
    expect(buildExplanation(input)).not.toMatch(/too long/i)
  })
})

describe("round 10: a catalog word is clean only inside a filter this query applies", () => {
  const catalogWith = (extra: Record<string, unknown>) => {
    const added = { ...lightRows([{ id: "px", title: "Plain Kush", category: "flower", categoryName: "Flower" }])[0], feelings: ["relaxed", "sleepy"], ...extra }
    return buildSnapshot([...rows, added]).vocab
  }
  const check = (query: string, v: typeof vocab) => {
    const parsed = parseRules(query, v)
    return { query, blocked: parsed.feelings_blocked, feelings: parsed.filters.feelings }
  }
  const OPPOSING = ["unlike", "rather", "zero", "skip", "ditch", "remove", "ignore", "forget", "outside", "beyond", "devoid", "fewer", "lower", "weaker"]

  it("the review's opposing words are negation words", () => {
    for (const word of OPPOSING) expect(NEGATION_WORDS.has(word)).toBe(true)
  })

  it("a loose word of a brand the query did not name in full blocks the feeling", () => {
    const v = catalogWith({ brand: "Kush Mints", brand_slugs: ["kush-mints"], brand_names: ["Kush Mints"], brand_text: "kush mints" })
    expect(check("relaxed kush", v)).toEqual({ query: "relaxed kush", blocked: true, feelings: [] })
    expect(check("relaxed mints", v)).toEqual({ query: "relaxed mints", blocked: true, feelings: [] })
    const parsed = expectOrdinary("relaxed kush", v)
    expect(parsed.unmapped).toEqual(["relaxed"])
    expect(parsed.filters.text).toBe("kush")
  })

  it("the whole brand phrase is a filter the query applies, and stays clean", () => {
    const v = catalogWith({ brand: "Kush Mints", brand_slugs: ["kush-mints"], brand_names: ["Kush Mints"], brand_text: "kush mints" })
    const parsed = parseRules("relaxed kush mints", v)
    expect(parsed.feelings_blocked).toBe(false)
    expect(parsed.filters.feelings).toEqual(["relaxed"])
    expect(parsed.filters.brands).toEqual(["kush-mints"])
  })

  it("a line word matched no filter, so it blocks", () => {
    expect(check("relaxed baby jeeter", vocab)).toEqual({ query: "relaxed baby jeeter", blocked: true, feelings: [] })
    expect(check("relaxed baby", vocab).blocked).toBe(true)
  })

  it("a subcategory or category word the parser does not map blocks, one it maps stays clean", () => {
    const v = catalogWith({ subcategory: "hte-diamonds", category_handles: ["boutique-shop"], category_names: ["Boutique Shop"] })
    expect(check("relaxed hte", v).blocked).toBe(true)
    expect(check("relaxed boutique", v).blocked).toBe(true)
    expect(check("relaxed shop", v).blocked).toBe(true)
    expect(check("relaxed diamonds", v).blocked).toBe(false)
  })

  describe("class sweep: every opposing word as a one- and two-word brand, category, subcategory and line", () => {
    const kinds: Array<[string, (w: string) => Record<string, unknown>]> = [
      ["one-word brand", (w) => ({ brand: w, brand_slugs: [w], brand_names: [w], brand_text: w })],
      ["brand starting with it", (w) => ({ brand: `${w} Gravity`, brand_slugs: [`${w}-gravity`], brand_names: [`${w} Gravity`], brand_text: `${w} gravity` })],
      ["brand ending with it", (w) => ({ brand: `Gravity ${w}`, brand_slugs: [`gravity-${w}`], brand_names: [`Gravity ${w}`], brand_text: `gravity ${w}` })],
      ["one-word category", (w) => ({ category_handles: [w], category_names: [w] })],
      ["two-word category", (w) => ({ category_handles: [`${w}-gravity`], category_names: [`${w} Gravity`] })],
      ["one-word subcategory", (w) => ({ subcategory: w })],
      ["two-word subcategory", (w) => ({ subcategory: `${w}-gravity` })],
      ["one-word line", (w) => ({ product_type: w, product_type_slug: w })],
      ["two-word line", (w) => ({ product_type: `${w} Gravity`, product_type_slug: `${w}-gravity` })],
    ]

    it.each(kinds)("%s never carries the word beside a feeling", (name, build) => {
      const failures: string[] = []
      for (const w of OPPOSING) {
        const v = catalogWith(build(w))
        for (const query of [`relaxed ${w} sleepy`, `relaxed ${w}`, `${w} relaxed`, `relaxed ${w} gravity`, `relaxed gravity ${w}`, `relaxed ${w} gravity sleepy`]) {
          const r = check(query, v)
          if (!r.blocked || r.feelings.length > 0) failures.push(`${name}: ${query}`)
        }
      }
      expect(failures).toEqual([])
    })
  })
})

describe("round 10: query words never read inherited object keys", () => {
  const keys = Array.from(new Set(Object.getOwnPropertyNames(Object.prototype).map((name) => normalizeQuery(name)).filter(Boolean)))

  it("covers the word a shopper can actually type", () => {
    expect(keys).toEqual(expect.arrayContaining(["constructor", "tostring", "valueof", "hasownproperty"]))
  })

  it.each(keys)("%s is an ordinary unknown word", (word) => {
    expect(sizeOfWord(word)).toBeUndefined()
    expect(feelingOfWord(word)).toBeUndefined()
    expect(lookupCatalogWord(word)).toBeUndefined()
    expect(expansionTerms(word)).toEqual([])
    const alone = parseRules(word, vocab)
    expect(alone.filters.sizes).toEqual([])
    expect(alone.filters.categories).toEqual([])
    expect(alone.filters.feelings).toEqual([])
    expect(alone.extracted).toBe(false)
    const beside = expectOrdinary(`relaxed ${word}`)
    expect(beside.filters.sizes).toEqual([])
    expect(beside.feelings_blocked).toBe(true)
    expect(beside.filters.text).toBe(word)
  })

  it("under a health query the word is searched like any other, not silently dropped", async () => {
    setSnapshotForTesting(buildSnapshot(rows))
    const raw = jest.fn(async (_sql: string) => ({ rows: [] }))
    try {
      const result = await smartSearch({ db: { raw }, store: new MemoryStore(), limits: loadLimits({}) }, { q: "anxiety constructor", limit: 12, mode: "auto", ip: "127.0.0.1" })
      expect(result.filters.text).toContain("constructor")
      expect(result.filters.sizes).toEqual([])
    } finally {
      setSnapshotForTesting(null)
    }
  })
})

describe("round 11: a digit word beside a feeling is clean only when a price or size filter used it above zero", () => {
  const run = (query: string) => {
    const parsed = parseRules(query, vocab)
    return { query, blocked: parsed.feelings_blocked, feelings: parsed.filters.feelings, parsed }
  }
  const positions = (form: string) => [`relaxed ${form}`, `${form} relaxed`, `relaxed ${form} sleepy`, `${form} sleepy relaxed`, `relaxed and ${form} flower`]
  const numbers = Array.from({ length: 11 }, (_, n) => n)

  it("every number 0 to 10 in a form a filter consumes keeps the feeling, from 1 up, in every position", () => {
    const failures: string[] = []
    for (const n of numbers) {
      for (const form of [`${n}g`, `${n} g`, `${n}oz`, `$${n}`, `under $${n}`, `under ${n}`, `${n} dollars`, `${n} bucks`, `between ${n} and 12`]) {
        for (const query of positions(form)) {
          const r = run(query)
          const shouldApply = n > 0
          if (r.blocked === shouldApply || (r.feelings.length > 0) !== shouldApply) failures.push(`${query} (blocked=${r.blocked})`)
        }
      }
    }
    expect(failures).toEqual([])
  })

  it("every number 0 to 10 the parser did not apply (bare, unit it ignores, glued letters) blocks the feeling in every position", () => {
    const failures: string[] = []
    for (const n of numbers) {
      for (const form of [`${n}`, `${n}%`, `${n}mg`, `${n} mg`, `${n}not`, `${n}less`, `${n}x`, `${n}.5`, `${n}/8`, `${n}lb`]) {
        for (const query of positions(form)) {
          // 1/8 is a real ounce fraction a size filter consumes.
          if (form === "1/8") continue
          const r = run(query)
          const ordinary = parseOrdinary(query, vocab)
          const same = JSON.stringify([r.parsed.filters, r.parsed.unmapped]) === JSON.stringify([ordinary.filters, ordinary.unmapped])
          if (!r.blocked || r.feelings.length > 0 || !same || !r.parsed.shape_stray.some((u) => u.includes(String(n)))) failures.push(query)
        }
      }
    }
    expect(failures).toEqual([])
  })

  it.each(["relaxed 0 sleepy", "relaxed 0% sleepy", "relaxed 0g sleepy", "0 sleepy relaxed", "relaxed 0not", "relaxed 2less", "relaxed $0", "relaxed 0 dollars", "relaxed under $0", "relaxed 0oz", "relaxed 0mg"])(
    "%s applies no feeling and names the number",
    (query) => {
      const r = run(query)
      expect(r.blocked).toBe(true)
      expect(r.feelings).toEqual([])
      expectOrdinary(query)
      expect(r.parsed.unmapped).toContain("relaxed")
      expect(r.parsed.shape_stray.some((u) => /\d/.test(u))).toBe(true)
    }
  )

  it("a number written as a real price or size still works beside a feeling", () => {
    expect(run("relaxed under $40").parsed.filters.price_max).toBe(40)
    expect(run("relaxed 3.5g").parsed.filters.sizes).toEqual(["3.5g"])
    expect(run("relaxed 1/8oz").blocked).toBe(false)
    expect(run("relaxed eighth").blocked).toBe(false)
  })

  it("numbers keep working without a feeling", () => {
    for (const query of ["0", "710", "5mg edibles", "0g", "wedding cake 710"]) {
      expect(parseRules(query, vocab).feelings_blocked).toBe(false)
    }
  })

  it("a brand named with a number (710 Labs) stays clean beside a feeling", () => {
    const r = run("relaxed 710 labs")
    expect(r.blocked).toBe(false)
    expect(r.feelings).toEqual(["relaxed"])
  })
})

describe("round 11: a blocked feeling never swallows a word of a matched brand or tier phrase", () => {
  const brandCatalog = () => {
    const extra = lightRows([
      { id: "pa", title: "Pineapple Express", brand: "Old Pal", brandSlug: "old-pal", category: "flower", categoryName: "Flower" },
      { id: "pb", title: "Mango Haze", brand: "Big Chief", brandSlug: "big-chief", category: "flower", categoryName: "Flower" },
      { id: "pc", title: "Plain Value Flower", category: "flower", categoryName: "Flower", tier: "no-frills" },
    ])
    const base = lightRows().map((r, i) => ({ ...r, feelings: i === 0 ? ["relaxed", "sleepy"] : [] }))
    return buildSnapshot([...base, ...extra.map((r) => ({ ...r, feelings: [] }))]).vocab
  }
  const v = brandCatalog()
  const parse = (query: string) => parseRules(query, v)

  const cases: Array<[string, string, string[]]> = [
    ["relaxed raw garden", "raw-garden", ["raw", "garden"]],
    ["raw garden relaxed", "raw-garden", ["raw", "garden"]],
    ["relaxed old pal", "old-pal", ["old", "pal"]],
    ["old pal relaxed sleepy", "old-pal", ["old", "pal"]],
    ["relaxed big chief", "big-chief", ["big", "chief"]],
    ["big chief relaxed", "big-chief", ["big", "chief"]],
  ]

  it.each(cases)("%s blocks the feeling and searches the brand as the ordinary search does (a brand alone is a name search)", (query, slug, words) => {
    const parsed = expectOrdinary(query, v)
    expect(parsed.feelings_blocked).toBe(true)
    expect(parsed.filters.brands).toEqual([])
    for (const w of words) {
      expect(parsed.unmapped).not.toContain(w)
      expect(parsed.filters.text.split(" ")).toContain(w)
    }
    expect(parsed.unmapped).toContain("relaxed")
    expect(parsed.shape_stray).toEqual([])
    expect(slug).toBeTruthy()
  })

  it("a real stray word blocks the feeling and the ordinary search keeps every word, the brand included", () => {
    const parsed = expectOrdinary("relaxed zzqxv raw garden", v)
    expect(parsed.feelings_blocked).toBe(true)
    expect(parsed.unmapped).toEqual(["relaxed"])
    expect(parsed.filters.text).toBe("zzqxv raw garden")
  })

  it("a tier phrase with a structure word keeps its tier filter and is not reported", () => {
    const parsed = parse("relaxed no frills")
    expect(parsed.filters.tiers).toEqual(["no-frills"])
    expect(parsed.feelings_blocked).toBe(true)
    expect(parsed.unmapped).not.toContain("no")
    expect(parsed.unmapped).not.toContain("frills")
  })

  it("a brand alone is still a name search", () => {
    const parsed = parse("raw garden")
    expect(parsed.filters.brands).toEqual([])
    expect(parsed.filters.text).toBe("raw garden")
  })

  it("the explanation of the whole search names only the feeling, never the brand words", async () => {
    setSnapshotForTesting(buildSnapshot(lightRows().map((r, i) => ({ ...r, feelings: i === 0 ? ["relaxed"] : [] }))))
    const raw = jest.fn(async (_sql: string) => ({ rows: [{ ...rows[0], meta_text: "", total_n: 1, thc_n: 0 }] }))
    try {
      const result = await smartSearch({ db: { raw }, store: new MemoryStore(), limits: loadLimits({}) }, { q: "relaxed raw garden", limit: 12, mode: "auto", ip: "127.0.0.1" })
      // The ordinary search is untouched: a brand alone is a name search.
      expect(result.filters.brands).toEqual([])
      expect(result.filters.text).toBe("raw garden")
      expect(result.filters.feelings).toEqual([])
      expect(result.unmapped).toEqual(["relaxed"])
      expect(result.explanation).toContain('"relaxed" is not used as a feeling filter')
      expect(result.explanation).not.toMatch(/"relaxed raw/)
    } finally {
      setSnapshotForTesting(null)
    }
  })
})
