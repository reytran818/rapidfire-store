// Rule-based query parser: prices, sizes, strain words, category words, tiers,
// brands, sort words and "like X". It runs first on every smart query, so the
// common patterns ("indica under $40", "eighth of flower", "gummies") never
// need the model, and it is the whole smart layer when AI is off.
//
// Two jobs, kept apart. (1) The ORDINARY search: prices, sizes, categories, tiers, brands, sorts, "like X"
// and the effect words set aside as `unmapped`, computed exactly as it was before feelings existed
// (`scan(..., "ordinary")`). (2) The FEELING DECISION: whether a reviewed feeling filter applies
// (`scan(..., "feelings")`). `parseRules` returns the ordinary result untouched unless a feeling applies; a
// blocked feeling only sets `feelings_blocked` and never changes what is searched. "strong" only asks for a
// potency sort, which the caller honours only when real THC data exists.

import {
  discardedQueryTokens,
  editDistance,
  foldField,
  MAX_QUERY_CHARS,
  normalizeQuery,
  queryTooLong,
  rawQueryStrays,
  tokenize,
  typoBudget,
} from "./normalize"
import {
  applyFeelingPhrases,
  applyPhrases,
  EFFECT_WORDS,
  ORDINARY_EFFECT_WORDS,
  feelingOfWord,
  HEALTH_INTENT,
  FILLER_WORDS,
  INTENT_WORDS,
  lookupCatalogWord,
  NEGATION_WORDS,
  ounceFractionKey,
  sizeOfWord,
} from "./synonyms"
import { sizeKeyFromGrams } from "./sizes"
import type { RawFilters, Sort, Vocabulary } from "./types"

export type RuleParse = {
  normalized: string
  filters: RawFilters & {
    categories: string[]
    subcategories: string[]
    strain_types: string[]
    brands: string[]
    tiers: string[]
    sizes: string[]
    feelings: string[]
    price_min: number | null
    price_max: number | null
    in_stock: boolean
    text: string
  }
  /** Sorts the query asked for, in priority order. The first usable one wins. */
  sort_candidates: Sort[]
  /** "like X": the product name to resolve. */
  similar_text: string | null
  /** "cheaper" next to a "like X". */
  cheaper: boolean
  /** Asked for "strong" / "high THC": needs real lab data. */
  potency_intent: boolean
  /** Effect / health words that cannot become filters. */
  unmapped: string[]
  /** Anything structured was found besides free text. */
  extracted: boolean
  intent_words: string[]
  unknown_words: string[]
  /** The model could add something the rules cannot. */
  needs_model: boolean
  /** Feelings must not be used for this query: health intent, or unknown words beside a feeling. */
  feelings_blocked: boolean
  /** Words that are neither catalog words nor query structure (reported when they sit beside a feeling). */
  shape_stray: string[]
  /** Words of a matched brand or tier phrase that block a feeling; never reported, never swallowed. */
  phrase_stray: string[]
  /** The query is longer than the matching cap, so a feeling in it could not be checked and was not applied. */
  query_too_long: boolean
}

const MAX_PRICE = 100_000

function toNumber(s: string): number | null {
  const n = Number.parseFloat(s)
  return Number.isFinite(n) && n >= 0 && n <= MAX_PRICE ? n : null
}

const NUM = String.raw`(\d+(?:\.\d+)?)`
const NOT_UNIT = String.raw`(?![a-z0-9./])`

type Cursor = { s: string }

/** Replace every match with a space and hand each match to `fn`. */
function consume(cursor: Cursor, re: RegExp, fn: (m: RegExpExecArray) => void): void {
  const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`)
  let match: RegExpExecArray | null
  const matches: RegExpExecArray[] = []
  while ((match = global.exec(cursor.s)) !== null) {
    matches.push(match)
    if (match[0].length === 0) {
      global.lastIndex += 1
    }
  }
  if (matches.length === 0) {
    return
  }
  matches.forEach(fn)
  cursor.s = cursor.s.replace(global, " ").replace(/\s+/g, " ").trim()
}

/** A number a filter may use: finite and above zero. A zero (or unusable) value is a stray word beside a feeling. */
function positive(n: number | null): n is number {
  return n !== null && Number.isFinite(n) && n > 0
}

function extractSizes(cursor: Cursor, sizes: Set<string>, numberStray: string[]): void {
  // "1/8oz", "0.5oz", "2oz"
  consume(cursor, new RegExp(String.raw`(?<![a-z0-9./])(\d+/\d+|\d*\.?\d+)oz${NOT_UNIT}`), (m) => {
    const frac = /^(\d+)\/(\d+)$/.exec(m[1])
    const grams = Number.parseFloat(m[1]) * 28
    // The size is added exactly as the search always added it, a zero included ("0oz" is the "0g" size, which makes
    // a query structured). Only the feeling decision cares that a zero is not a usable number: it is recorded apart.
    const key = frac ? ounceFractionKey(Number(frac[1]), Number(frac[2])) : sizeKeyFromGrams(grams)
    if (key) sizes.add(key)
    if (!positive(frac ? Number(frac[1]) / Number(frac[2]) : grams)) numberStray.push(m[0].trim())
  })
  // "3.5g", "7g"
  consume(cursor, new RegExp(String.raw`(?<![a-z0-9./])(\d*\.?\d+)g${NOT_UNIT}`), (m) => {
    const n = Number.parseFloat(m[1])
    if (positive(n)) sizes.add(sizeKeyFromGrams(n))
    else numberStray.push(m[0].trim())
  })
  consume(cursor, /\bhalf (?:an? )?(?:oz|ounce)s?\b/, () => sizes.add("14g"))
  consume(cursor, /\bquarter (?:of an? |an? )?(?:oz|ounce)s?\b/, () => sizes.add("7g"))
  consume(cursor, /\b(?:an?|one) (?:oz|ounce)\b/, () => sizes.add("28g"))
  consume(cursor, /\bhalf (?:a )?(?:gram|g)\b/, () => sizes.add("0.5g"))
  consume(cursor, /\bquarter (?:pound|lb)s?\b/, () => sizes.add("112g"))
  consume(cursor, /\b(?:half (?:a )?pound|half lb)\b/, () => sizes.add("224g"))
  consume(cursor, /\b(?:pound|lb|lbs)\b/, () => sizes.add("448g"))
  consume(cursor, /\b(?:a |one |1 )?grams?\b/, () => sizes.add("1g"))
  // bare fractions of an ounce
  consume(cursor, /(?<![a-z0-9./])(1\/8|1\/4|1\/2)(?![a-z0-9./])/, (m) => {
    const frac = /^(\d+)\/(\d+)$/.exec(m[1])
    const key = frac ? ounceFractionKey(Number(frac[1]), Number(frac[2])) : null
    if (key) sizes.add(key)
    else numberStray.push(m[0].trim())
  })
}

type PriceBox = { min: number | null; max: number | null }

function extractPrices(cursor: Cursor, price: PriceBox, numberStray: string[]): void {
  // A price match counts as a clean number beside a feeling only when every number in it is above zero.
  const check = (m: RegExpExecArray, ...values: Array<number | null>): boolean => {
    if (values.every(positive)) return true
    numberStray.push(m[0].trim())
    return false
  }
  const setRange = (m: RegExpExecArray, a: string, b: string) => {
    const x = toNumber(a)
    const y = toNumber(b)
    check(m, x, y)
    if (x === null || y === null) return
    price.min = Math.min(x, y)
    price.max = Math.max(x, y)
  }
  consume(cursor, new RegExp(String.raw`\bbetween \$?${NUM} (?:and|to) \$?${NUM}${NOT_UNIT}`), (m) => setRange(m, m[1], m[2]))
  consume(cursor, new RegExp(String.raw`\$${NUM} (?:to|and|through) \$?${NUM}${NOT_UNIT}`), (m) => setRange(m, m[1], m[2]))
  consume(cursor, new RegExp(String.raw`\$${NUM} \$${NUM}${NOT_UNIT}`), (m) => setRange(m, m[1], m[2]))

  consume(
    cursor,
    new RegExp(String.raw`\b(?:around|about|roughly|approximately|near|close to) \$?${NUM}${NOT_UNIT}`),
    (m) => {
      const n = toNumber(m[1])
      check(m, n)
      if (n !== null) {
        price.min = Math.round(n * 0.8)
        price.max = Math.round(n * 1.2)
      }
    }
  )
  const maxWords = String.raw`(?:under|below|less than|lower than|cheaper than|up to|upto|max|maximum|at most|no more than|not more than|within|not over|beneath)`
  consume(cursor, new RegExp(String.raw`\b${maxWords} \$?${NUM}${NOT_UNIT}(?: dollars?| bucks?| usd)?`), (m) => {
    const n = toNumber(m[1])
    check(m, n)
    if (n !== null) price.max = n
  })
  consume(
    cursor,
    new RegExp(String.raw`\$?${NUM} ?(?:dollars?|bucks?|usd)? (?:or less|or under|or below|and under|and below|and less|or cheaper|max)\b`),
    (m) => {
      const n = toNumber(m[1])
      check(m, n)
      if (n !== null) price.max = n
    }
  )
  const minWords = String.raw`(?:over|above|more than|greater than|at least|atleast|min|minimum|starting at|starting from|from)`
  consume(cursor, new RegExp(String.raw`\b${minWords} \$?${NUM}${NOT_UNIT}(?: dollars?| bucks?| usd)?`), (m) => {
    const n = toNumber(m[1])
    check(m, n)
    if (n !== null) price.min = n
  })
  consume(cursor, new RegExp(String.raw`(?<![a-z0-9./])${NUM} (?:dollars?|bucks?|usd)\b`), (m) => {
    const n = toNumber(m[1])
    check(m, n)
    if (n !== null && price.max === null) price.max = n
  })
  consume(cursor, new RegExp(String.raw`\$${NUM}${NOT_UNIT}`), (m) => {
    const n = toNumber(m[1])
    check(m, n)
    if (n !== null && price.max === null) price.max = n
  })
  if (price.min !== null && price.max !== null && price.min > price.max) {
    ;[price.min, price.max] = [price.max, price.min]
  }
}

export type PhraseEntry = { tokens: string[]; kind: "tier" | "brand"; value: string }
// Keyed on what the index reads: the brand list, then checked against the tier and category lists. A vocabulary COPY
// that shares those lists (the per-request feeling filter, the "like X" fallback) therefore reuses the index.
const phraseCache = new WeakMap<object, { tiers: object; categories: object; index: Map<string, PhraseEntry[]> }>()

/** The brand and tier phrases of a vocabulary, built once per catalog snapshot and not once per request. */
export function phraseIndex(vocab: Vocabulary): Map<string, PhraseEntry[]> {
  const cached = phraseCache.get(vocab.brands)
  if (cached && cached.tiers === vocab.tiers && cached.categories === vocab.categories) {
    return cached.index
  }
  const index = new Map<string, PhraseEntry[]>()
  const categoryHandles = new Set(vocab.categories.map((c) => c.handle))
  const add = (kind: PhraseEntry["kind"], value: string, text: string) => {
    const tokens = tokenize(foldField(text))
    if (tokens.length === 0 || tokens.join("").length < 2) return
    const list = index.get(tokens[0]) ?? []
    if (!list.some((e) => e.kind === kind && e.value === value && e.tokens.join(" ") === tokens.join(" "))) {
      list.push({ tokens, kind, value })
    }
    index.set(tokens[0], list)
  }
  for (const tier of vocab.tiers) {
    if (categoryHandles.has(tier.value)) continue
    add("tier", tier.value, tier.label)
    add("tier", tier.value, tier.value.replace(/-/g, " "))
  }
  for (const brand of vocab.brands) {
    add("brand", brand.slug, brand.name)
    add("brand", brand.slug, brand.slug.replace(/-/g, " "))
  }
  for (const list of index.values()) {
    list.sort((a, b) => b.tokens.length - a.tokens.length)
  }
  phraseCache.set(vocab.brands, { tiers: vocab.tiers, categories: vocab.categories, index })
  return index
}

function isKnownWord(word: string, vocab: Vocabulary): boolean {
  if (/^\d/.test(word) || word.length <= 2) return true
  if (vocab.words.has(word)) return true
  const budget = typoBudget(word.length)
  if (budget === 0) return false
  for (const known of vocab.words) {
    if (Math.abs(known.length - word.length) <= budget && editDistance(word, known, budget) <= budget) {
      return true
    }
  }
  // plural / suffix forms: "indicas", "colours"
  return vocab.words.has(word.replace(/e?s$/, ""))
}

const SORT_PRIORITY: Sort[] = ["potency", "price_asc", "price_desc", "newest", "popular"]

const GLUE_WORDS = new Set([
  "under",
  "over",
  "below",
  "above",
  "than",
  "but",
  "leaning",
  "dominant",
  "strain",
  "strains",
  "kind",
  "around",
  "about",
  "least",
  "most",
  "more",
  "less",
  "or",
  "and",
  "to",
  "from",
  "of",
  "off",
])

/** Product-name words looked up for "like X". Only the lookup is capped: the shape check sees every word. */
const SIMILAR_NAME_TOKENS = 6

type ScanMode = "ordinary" | "feelings"

/**
 * Parse a query. The ordinary search is computed with feelings ignored (as before feelings existed). Only when
 * the feeling decision applies a feeling is the feeling parse returned; otherwise the ordinary parse is
 * returned untouched, carrying only the decision's flags.
 */
export function parseRules(query: string, vocab: Vocabulary): RuleParse {
  const ordinary = parseOrdinary(query, vocab)
  const decision = scan(query, vocab, "feelings")
  if (decision.filters.feelings.length > 0) return decision
  return {
    ...ordinary,
    feelings_blocked: decision.feelings_blocked,
    shape_stray: decision.shape_stray,
    phrase_stray: decision.phrase_stray,
    query_too_long: decision.query_too_long,
  }
}

/**
 * The ordinary search alone: the parse exactly as it was before feelings existed (feelings ignored, only the
 * ordinary effect words set aside). Exported so tests can pin it; `parseRules` returns it whenever no feeling applies.
 */
export function parseOrdinary(query: string, vocab: Vocabulary): RuleParse {
  // Only the first MAX_QUERY_CHARS characters as typed: the cut falls exactly where it always did.
  return scan(query.slice(0, MAX_QUERY_CHARS), vocab, "ordinary")
}

function scan(query: string, vocab: Vocabulary, mode: ScanMode): RuleParse {
  const decide = mode === "feelings"
  const normalized = normalizeQuery(query)
  // Words the length cap dropped before any check: they are judged like every other word.
  const discarded = discardedQueryTokens(query)
  // Characters the folding deletes (a leading "-", "!", "~", a non-Latin letter, an emoji) are judged on the RAW query.
  const rawStrays = rawQueryStrays(query)
  const cursor: Cursor = { s: normalized }
  const sizes = new Set<string>()
  const price: PriceBox = { min: null, max: null }
  const sortSet = new Set<Sort>()
  let potencyIntent = false
  let inStock = false
  let cheaper = false
  // The product name looked up for "like X" (capped); the shape check always sees the whole phrase.
  let similarText: string | null = null
  let similarFull: string | null = null
  const triggerStray: string[] = []

  const numberStray: string[] = []
  extractSizes(cursor, sizes, numberStray)
  extractPrices(cursor, price, numberStray)

  // multi-word sort / stock phrases
  consume(cursor, /\b(?:best sellers?|best selling|top sellers?|top rated|fan favou?rites?|most popular)\b/, () =>
    sortSet.add("popular")
  )
  consume(cursor, /\b(?:new arrivals?|just dropped|new drops?|newest|latest|new in)\b/, () => sortSet.add("newest"))
  consume(cursor, /\b(?:most expensive|priciest|highest price)\b/, () => sortSet.add("price_desc"))
  consume(cursor, /\b(?:lowest price|low price|low priced|best price|best deals?)\b/, () => sortSet.add("price_asc"))
  consume(cursor, /\b(?:in stock|available now|available|in-stock)\b/, () => {
    inStock = true
  })
  consume(cursor, /\b(?:cheaper|less expensive|more affordable)\b/, () => {
    cheaper = true
  })

  // "like X" / "similar to X"
  const similar =
    /(?:^|\s)(?:(?:something|anything|one|stuff|a|an|some|something a bit|more) )*(?:like|similar to|similar|reminds me of|alternatives? to|instead of|more like)\s+(.+)$/.exec(
      cursor.s
    )
  if (similar) {
    const phraseStart = similar.index + similar[0].length - similar[1].length
    // The words that introduced the phrase ("instead of", "reminds me of", "a bit like") are judged like
    // every other word: only allow-listed connectors may sit beside a feeling.
    for (const t of tokenize(cursor.s.slice(similar.index, phraseStart))) {
      if (!FEELING_SHAPE_ALLOWED.has(t)) triggerStray.push(t)
    }
    const phrase = tokenize(similar[1])
    const name = phrase
      .filter((t) => !["but", "and", "or", "just", "only"].includes(t))
      .slice(0, SIMILAR_NAME_TOKENS)
      .join(" ")
    if (name) {
      similarText = name
      // Every word of the phrase, none dropped: the shape check judges them all.
      similarFull = phrase.join(" ")
      cursor.s = cursor.s.slice(0, similar.index).trim()
    }
  }

  // Feeling phrases ("couch lock") collapse only for the decision; the ordinary search reads the words as typed.
  const s2 = decide ? applyFeelingPhrases(cursor.s) : applyPhrases(cursor.s)
  const tokens = tokenize(s2)
  const used = new Array<boolean>(tokens.length).fill(false)

  const vocabCategories = new Set(vocab.categories.map((c) => c.handle))
  const vocabSubcategories = new Set(vocab.subcategories.map((c) => c.value))
  const vocabStrains = new Set(vocab.strain_types.map((c) => c.value))
  const feelings = new Set<string>()
  const allowedFeelings = new Set((vocab.feelings ?? []).filter((f) => f.count > 0).map((f) => f.value))
  const healthIntent = HEALTH_INTENT.test(normalized) || discarded.some((t) => HEALTH_INTENT.test(t))
  const categories = new Set<string>()
  const subcategories = new Set<string>()
  const strains = new Set<string>()
  const tiers = new Set<string>()
  const brandMatches: Array<{ slug: string; start: number; end: number }> = []
  const unmapped: string[] = []
  const feelingTokens: number[] = []
  // Effect words that are not an applied feeling (absent from the catalog): unmapped, and stray beside a feeling.
  const effectTokens: number[] = []
  // Tier and brand phrases the query named: [start, end) token ranges.
  const phraseHits: Array<{ start: number; end: number; kind: PhraseEntry["kind"] }> = []
  const phrases = phraseIndex(vocab)
  const namedPhrase = (i: number): PhraseEntry | undefined =>
    phrases.get(tokens[i])?.find((e) => e.tokens.every((t, k) => tokens[i + k] === t))
  const takePhrase = (i: number, hit: PhraseEntry): void => {
    phraseHits.push({ start: i, end: i + hit.tokens.length, kind: hit.kind })
    if (hit.kind === "tier") {
      tiers.add(hit.value)
      for (let k = 0; k < hit.tokens.length; k++) used[i + k] = true
    } else {
      brandMatches.push({ slug: hit.value, start: i, end: i + hit.tokens.length })
    }
  }

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    // strain words
    const strain = /^(indica|sativa|hybrid|cbd)s?$/.exec(tok)
    if (strain && vocabStrains.has(strain[1])) {
      strains.add(strain[1])
      used[i] = true
      continue
    }
    // sort words
    if (/^(cheap|cheapest|affordable|budget|inexpensive|bargain)$/.test(tok)) {
      sortSet.add("price_asc")
      used[i] = true
      continue
    }
    if (/^(popular|bestsellers?|trending|favou?rites?)$/.test(tok)) {
      sortSet.add("popular")
      used[i] = true
      continue
    }
    if (/^(strong|strongest|potent)$/.test(tok)) {
      potencyIntent = true
      sortSet.add("potency")
      used[i] = true
      continue
    }
    // A brand or tier name that starts with an effect or feeling word ("Happy Camper", "Sleepy Joe") is looked up
    // BEFORE the word is read as an effect or a feeling, so it still matches as a name.
    const effectLike = decide
      ? feelingOfWord(tok) !== undefined || EFFECT_WORDS.has(tok) || HEALTH_INTENT.test(tok)
      : ORDINARY_EFFECT_WORDS.has(tok)
    if (effectLike) {
      const named = namedPhrase(i)
      if (named) {
        takePhrase(i, named)
        i += named.tokens.length - 1
        continue
      }
    }
    const feeling = decide ? feelingOfWord(tok) : undefined
    if (feeling && !healthIntent && allowedFeelings.has(feeling)) {
      feelings.add(feeling)
      feelingTokens.push(i)
      used[i] = true
      continue
    }
    if (decide ? EFFECT_WORDS.has(tok) || HEALTH_INTENT.test(tok) : ORDINARY_EFFECT_WORDS.has(tok)) {
      unmapped.push(tok)
      effectTokens.push(i)
      used[i] = true
      continue
    }
    // size words that survived the numeric pass
    const size = sizeOfWord(tok)
    if (size) {
      sizes.add(size)
      used[i] = true
      continue
    }
    // category / subcategory words
    const word = lookupCatalogWord(tok)
    if (word) {
      const cats = (word.categories ?? []).filter((c) => vocabCategories.has(c))
      const subs = (word.subcategories ?? []).filter((c) => vocabSubcategories.has(c))
      if (cats.length > 0 || subs.length > 0) {
        cats.forEach((c) => categories.add(c))
        subs.forEach((c) => subcategories.add(c))
        used[i] = true
        continue
      }
    }
    // tier / brand phrases
    const hit = namedPhrase(i)
    if (hit) {
      takePhrase(i, hit)
      i += hit.tokens.length - 1
    }
  }

  // THE FEELING DECISION (only the "feelings" scan; the ordinary scan never reaches it). A feeling is used only when the WHOLE query has a clean shape, judged by an ALLOW-LIST. First the RAW
  // query: it must not be longer than the matching cap (the tail would never be matched or checked), and
  // (rawQueryStrays) only ASCII letters, digits, spaces and . / $ % ' & , and an inner hyphen are clean; any other
  // character anywhere (a leading "-", "!", "~", "+", a non-ASCII letter, an emoji, a symbol) blocks the feeling,
  // because the folding would delete it unseen. Then every word that no filter consumed (before or after a
  // "like X" split, however long, including words the length cap cut) must be a number a price or size
  // filter consumed above zero (consumption happens before tokenizing; any digit word left over, a bare number, a
  // zero, "0not", "5mg", is stray) or one of FEELING_SHAPE_ALLOWED; a word of a brand or tier phrase the query named (a filter this query applies) is
  // clean too unless it is a negation, intent, glue, filler, effect or health word or is 3 letters or fewer. A
  // loose catalog word that matched no filter is stray like any other. Any other word, whatever it means (a
  // symptom, a negation, a comparison, an intent or glue word, an effect word the catalog has no feeling for,
  // anything unknown), blocks the feeling and is reported unmapped. There is no list of bad words to keep complete.
  let feelingsBlocked = false
  let shapeStray: string[] = []
  let phraseStray: string[] = []
  let queryTooLongBlocked = false
  if (decide) {
    const overLong = queryTooLong(query)
    const innerFeelings = new Set<string>()
    if (similarFull) {
      for (const t of tokenize(applyFeelingPhrases(similarFull))) {
        const f = feelingOfWord(t)
        if (f && allowedFeelings.has(f)) innerFeelings.add(f)
      }
    }
    const innerHasFeeling = innerFeelings.size > 0
    const brandWord = new Array<boolean>(tokens.length).fill(false)
    const tierWord = new Array<boolean>(tokens.length).fill(false)
    for (const { start, end, kind } of phraseHits) {
      for (let k = start; k < end; k++) (kind === "brand" ? brandWord : tierWord)[k] = true
    }
    // Words of a brand or tier phrase the query named that may not sit beside a feeling: they block it, but they
    // belong to a filter this query applies, so they are never reported as unmapped and never swallowed.
    const phraseStrayTokens: number[] = []
    const strayTokens: number[] = []
    tokens.forEach((t, i) => {
      if (FEELING_SHAPE_ALLOWED.has(t)) return
      if (brandWord[i]) {
        if (!isCleanBrandWord(t)) phraseStrayTokens.push(i)
      } else if (tierWord[i]) {
        if (isStructureWord(t) || (/\d/.test(t) && !isPositiveNumberWord(t))) phraseStrayTokens.push(i)
      } else if (!used[i]) {
        strayTokens.push(i)
      }
    })
    const strayDiscarded = discarded.filter((t) => !FEELING_SHAPE_ALLOWED.has(t))
    const innerParse = similarFull ? scan(similarFull, vocab, "feelings") : null
    shapeStray = [
      ...strayTokens.map((i) => tokens[i]),
      ...effectTokens.map((i) => tokens[i]),
      ...triggerStray,
      ...strayDiscarded,
      ...(innerParse?.shape_stray ?? []),
      ...rawStrays.map((r) => r.label),
      ...numberStray,
    ]
    phraseStray = [...phraseStrayTokens.map((i) => tokens[i]), ...(innerParse?.phrase_stray ?? [])]
    feelingsBlocked = healthIntent
    if ((feelings.size > 0 || innerHasFeeling) && (shapeStray.length > 0 || phraseStray.length > 0 || overLong)) {
      feelingsBlocked = true
      queryTooLongBlocked = overLong
      feelings.clear()
    }
  }

  const structured =
    feelings.size > 0 ||
    categories.size > 0 ||
    subcategories.size > 0 ||
    strains.size > 0 ||
    tiers.size > 0 ||
    sizes.size > 0 ||
    price.min !== null ||
    price.max !== null ||
    inStock ||
    sortSet.size > 0 ||
    similarText !== null ||
    cheaper

  // A brand alone is a name search, not a filter; with anything else it narrows.
  const brands = new Set<string>()
  if (structured) {
    for (const m of brandMatches) {
      brands.add(m.slug)
      for (let k = m.start; k < m.end; k++) used[k] = true
    }
  }

  const leftover = tokens.filter(
    (t, i) => !used[i] && !FILLER_WORDS.has(t) && !GLUE_WORDS.has(t) && !INTENT_FILLER.has(t)
  )
  // Request words ("party", "gift") describe the occasion, not the product: never searched for.
  const residual = leftover.filter((t) => !INTENT_WORDS.has(t))
  const intentWords = tokens.filter((t) => INTENT_WORDS.has(t) && !MODEL_NEUTRAL.has(t))
  // The feeling scan is only asked for its decision unless a feeling applies: skip the typo lookups then.
  const unknownWords = decide && feelings.size === 0 ? [] : leftover.filter((t) => !isKnownWord(t, vocab))
  const needsModel = (intentWords.length > 0 && unknownWords.length > 0) || unknownWords.length >= 3

  const sortCandidates = SORT_PRIORITY.filter((s) => sortSet.has(s))
  const sizeKeys = Array.from(sizes)

  return {
    normalized,
    filters: {
      categories: Array.from(categories),
      subcategories: Array.from(subcategories),
      strain_types: Array.from(strains),
      brands: Array.from(brands),
      tiers: Array.from(tiers),
      product_types: [],
      sizes: sizeKeys,
      feelings: Array.from(feelings),
      price_min: price.min,
      price_max: price.max,
      in_stock: inStock,
      sort: sortCandidates[0] ?? "relevance",
      text: residual.slice(0, 6).join(" "),
    },
    sort_candidates: sortCandidates,
    similar_text: similarText,
    cheaper,
    potency_intent: potencyIntent,
    unmapped: Array.from(new Set(unmapped)),
    extracted: structured,
    intent_words: Array.from(new Set(intentWords)),
    unknown_words: unknownWords,
    needs_model: needsModel,
    feelings_blocked: feelingsBlocked,
    shape_stray: shapeStray,
    phrase_stray: phraseStray,
    query_too_long: queryTooLongBlocked,
  }
}

/**
 * The ONLY connectors that may sit beside a feeling (the allow-list). Everything else is a stray word and
 * blocks the feeling, including every negation ("not", "no", "without", "never"), comparison ("less",
 * "more", "than", "better"), intent ("but", "instead") and glue word, and all one- and two-letter words.
 */
export const FEELING_SHAPE_ALLOWED: ReadonlySet<string> = new Set([
  "and", "or", "for", "with", "a", "an", "the", "some", "something", "anything", "me", "i", "want", "need",
  "show", "find", "looking", "like", "similar", "to", "in", "im",
])

/** Negation, comparison, intent, glue, filler and model-neutral words: never filter words. */
function isStructureWord(word: string): boolean {
  return (
    NEGATION_WORDS.has(word) ||
    INTENT_WORDS.has(word) ||
    FILLER_WORDS.has(word) ||
    GLUE_WORDS.has(word) ||
    MODEL_NEUTRAL.has(word)
  )
}

/**
 * A plain number above zero ("710"). Beside a feeling a digit word is clean ONLY when a price or size filter
 * consumed it with such a value (that happens before tokenizing, so it never reaches the stray check); any word
 * still holding a digit afterwards (a bare number, a zero, "0not", "2less", "5mg", "5%") is stray. Inside a brand
 * or tier phrase the query named, only a plain number above zero is part of the name.
 */
function isPositiveNumberWord(word: string): boolean {
  return /^\d+(\.\d+)?$/.test(word) && Number(word) > 0
}

/**
 * Whether a word of a brand phrase the query named may sit beside a feeling. The brand is a filter this query
 * applies, so its words are clean, except a negation, comparison, intent, glue, filler, effect or health word,
 * or a word of 3 letters or fewer (unless allow-listed or a number), whatever name the catalog gives it.
 */
function isCleanBrandWord(word: string): boolean {
  if (FEELING_SHAPE_ALLOWED.has(word) || isPositiveNumberWord(word)) return true
  if (/\d/.test(word)) return false
  return !(isStructureWord(word) || word.length <= 3 || HEALTH_INTENT.test(word) || EFFECT_WORDS.has(word))
}

// words that are intent signals but do not need a model on their own
const MODEL_NEUTRAL = new Set([
  "for",
  "like",
  "similar",
  "cheaper",
  "but",
  "than",
  "something",
  "anything",
  "good",
  "best",
  "nice",
  "want",
  "need",
  "looking",
  "stronger",
  "better",
  "instead",
])
const INTENT_FILLER = new Set(["a", "an", "the", "for", "to", "in", "on", "with"])
