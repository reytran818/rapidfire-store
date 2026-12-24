// Synonyms for the instant layer and the rule-based parser. One table, two
// uses: the instant layer widens a word into catalog terms ("carts" also
// matches vapes), and the rule parser turns the same words into filters.
//
// Feelings map only to reviewed, saved vocabulary terms. Medical needs never map.

import { HEALTH_CLAIM_TERMS } from "../ai/listing/health-terms"
import { DENIED_FEELINGS } from "../ai/feelings/schema"
import { sizeKeyFromGrams } from "./sizes"

export type CatalogWord = {
  /** Category handles the word stands for. */
  categories?: string[]
  /** strain_profile.subcategory values the word stands for. */
  subcategories?: string[]
  /** Extra search terms for the instant layer only. */
  terms?: string[]
}

const FLOWER: CatalogWord = { categories: ["flower"] }
const VAPES: CatalogWord = { categories: ["vapes"] }
const PREROLLS: CatalogWord = { categories: ["pre-rolls"] }
const EDIBLES: CatalogWord = { categories: ["edibles"] }
const EXTRACTS: CatalogWord = { categories: ["extracts"] }

/** Keyed by a single normalised word. Multi-word phrases are collapsed first (see PHRASES). */
export const CATALOG_WORDS: Record<string, CatalogWord> = {
  // flower
  flower: FLOWER,
  flowers: FLOWER,
  bud: FLOWER,
  buds: FLOWER,
  nug: FLOWER,
  nugs: FLOWER,
  smalls: { categories: ["flower"], subcategories: ["smalls"] },
  // vapes
  vape: VAPES,
  vapes: VAPES,
  vaping: VAPES,
  vaporizer: VAPES,
  vaporizers: VAPES,
  cart: { categories: ["vapes"], terms: ["cartridge"] },
  carts: { categories: ["vapes"], terms: ["cartridge"] },
  cartridge: { categories: ["vapes"], subcategories: ["cartridge"] },
  cartridges: { categories: ["vapes"], subcategories: ["cartridge"] },
  disposable: { categories: ["vapes"], subcategories: ["disposable"] },
  disposables: { categories: ["vapes"], subcategories: ["disposable"] },
  pod: { categories: ["vapes"], subcategories: ["pod"] },
  pods: { categories: ["vapes"], subcategories: ["pod"] },
  battery: { categories: ["vapes"], subcategories: ["battery"] },
  batteries: { categories: ["vapes"], subcategories: ["battery"] },
  // pre-rolls (PHRASES folds "pre roll", "pre-rolls", "pre rolled" into "preroll")
  preroll: PREROLLS,
  prerolls: PREROLLS,
  joint: PREROLLS,
  joints: PREROLLS,
  spliff: PREROLLS,
  spliffs: PREROLLS,
  blunt: PREROLLS,
  blunts: PREROLLS,
  // edibles
  edible: { categories: ["edibles"], terms: ["gummy", "chocolate"] },
  edibles: { categories: ["edibles"], terms: ["gummy", "chocolate"] },
  gummy: { categories: ["edibles"], subcategories: ["gummy"] },
  gummies: { categories: ["edibles"], subcategories: ["gummy"] },
  gummi: { categories: ["edibles"], subcategories: ["gummy"] },
  chocolate: { categories: ["edibles"], subcategories: ["chocolate"] },
  chocolates: { categories: ["edibles"], subcategories: ["chocolate"] },
  candy: { categories: ["edibles"], terms: ["gummy", "chocolate"] },
  candies: { categories: ["edibles"], terms: ["gummy", "chocolate"] },
  drink: { categories: ["edibles"], subcategories: ["beverage"] },
  drinks: { categories: ["edibles"], subcategories: ["beverage"] },
  beverage: { categories: ["edibles"], subcategories: ["beverage"] },
  beverages: { categories: ["edibles"], subcategories: ["beverage"] },
  soda: { categories: ["edibles"], subcategories: ["beverage"] },
  // extracts
  extract: EXTRACTS,
  extracts: EXTRACTS,
  concentrate: EXTRACTS,
  concentrates: EXTRACTS,
  dab: EXTRACTS,
  dabs: EXTRACTS,
  wax: EXTRACTS,
  shatter: EXTRACTS,
  badder: { categories: ["extracts"], subcategories: ["badder", "hte-badder"] },
  batter: { categories: ["extracts"], subcategories: ["badder", "hte-badder"] },
  diamonds: { categories: ["extracts"], subcategories: ["hte-diamonds"] },
  sugar: { categories: ["extracts"], subcategories: ["hte-sugar"] },
  rosin: { categories: ["extracts"], subcategories: ["live-rosin"] },
  // accessories and merch
  accessory: { categories: ["accessories"] },
  accessories: { categories: ["accessories"] },
  shirt: { categories: ["shirts"] },
  shirts: { categories: ["shirts"] },
  tee: { categories: ["shirts"] },
  tees: { categories: ["shirts"] },
  hoodie: { categories: ["sweatshirts"] },
  hoodies: { categories: ["sweatshirts"] },
  sweatshirt: { categories: ["sweatshirts"] },
  sweatshirts: { categories: ["sweatshirts"] },
  pants: { categories: ["pants"] },
  merch: { categories: ["merch"] },
}

/** Multi-word phrases collapsed into one word before tokenising. Order matters. */
export const PHRASES: Array<[RegExp, string]> = [
  [/\bpre[- ]?roll(?:ed|s)?\b/g, "preroll"],
  [/\bvape (?:pens?|carts?|cartridges?)\b/g, "vapes"],
  [/\blive rosin\b/g, "liverosin"],
  [/\bhash rosin\b/g, "liverosin"],
  [/\bhigh thc\b/g, "strong"],
  [/\bhigh potency\b/g, "strong"],
  [/\bmost potent\b/g, "strong"],
]

/** Collapsed phrase words that stand for something concrete. */
export const PHRASE_WORDS: Record<string, CatalogWord> = {
  preroll: PREROLLS,
  liverosin: { categories: ["extracts"], subcategories: ["live-rosin"] },
}

export function applyPhrases(normalized: string): string {
  let out = normalized
  for (const [re, to] of PHRASES) {
    out = out.replace(re, to)
  }
  return out
}

/**
 * Phrases that name a feeling. ONLY the feeling decision and the removal of an applied feeling's words read them:
 * the ordinary search and the instant matcher keep the text exactly as the shopper typed it ("couch lock" stays
 * two words there), so they are NOT part of PHRASES.
 */
export const FEELING_PHRASES: Array<[RegExp, string]> = [
  [/\bwell being\b/g, "wellbeing"],
  [/\bbody[ _-]high\b/g, "bodyhigh"],
  [/\bhead[ _-]high\b/g, "headhigh"],
  [/\bcouch[ _-]lock\b/g, "couchlock"],
]

/** applyPhrases plus the feeling phrases: for the feeling decision only (see FEELING_PHRASES). */
export function applyFeelingPhrases(normalized: string): string {
  let out = normalized
  for (const [re, to] of FEELING_PHRASES) {
    out = out.replace(re, to)
  }
  return applyPhrases(out)
}

/**
 * A value stored under `key` itself, never one inherited from Object.prototype ("constructor" is a word a
 * shopper can type). Every lookup keyed by a query word goes through this.
 */
export function ownValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined
}

export function lookupCatalogWord(word: string): CatalogWord | undefined {
  return ownValue(CATALOG_WORDS, word) ?? ownValue(PHRASE_WORDS, word)
}

/**
 * Size words. Values are canonical size keys in grams. "half" and "quarter"
 * are only sizes when no gram follows ("half gram" is 0.5 g, handled in rules).
 */
export const SIZE_WORDS: Record<string, string> = {
  eighth: "3.5g",
  eighths: "3.5g",
  quarter: "7g",
  quarters: "7g",
  qtr: "7g",
  half: "14g",
  halves: "14g",
  zip: "28g",
  zips: "28g",
  oz: "28g",
  ounce: "28g",
  ounces: "28g",
  qp: "112g",
}

/** A fraction of an ounce as a size key: 1/8 -> 3.5g. */
export function ounceFractionKey(numerator: number, denominator: number): string | null {
  if (!denominator || !Number.isFinite(numerator / denominator)) {
    return null
  }
  return sizeKeyFromGrams((numerator / denominator) * 28)
}

/** The size key a word stands for ("eighth" is 3.5g), or undefined. */
export function sizeOfWord(word: string): string | undefined {
  return ownValue(SIZE_WORDS, word)
}

/** Explicit non-medical synonyms. "sleep" and treatment phrases are deliberately absent. */
export const FEELING_SYNONYMS: Record<string, string> = {
  relaxed: "relaxed", relax: "relaxed", relaxing: "relaxed", relaxation: "relaxed", chill: "relaxed",
  calm: "calm", happy: "happy", euphoric: "euphoric", uplifted: "uplifted", uplifting: "uplifted",
  energetic: "energetic", energy: "energetic", energizing: "energetic", energising: "energetic",
  creative: "creative", creativity: "creative", focused: "focused", focus: "focused", motivated: "motivated",
  social: "social", talkative: "talkative", giggly: "giggly", sleepy: "sleepy", sedated: "sedated",
  hungry: "hungry", tingly: "tingly", bodyhigh: "body_high", headhigh: "head_high", couchlock: "couch_lock",
}

/** The catalog feeling a word stands for ("chill" is relaxed), or undefined. */
export function feelingOfWord(word: string): string | undefined {
  return ownValue(FEELING_SYNONYMS, word)
}

/**
 * Terms of the listing compliance health vocabulary that are ALSO catalog feelings ("sleepy", "focused",
 * "calm"): they stay usable as feelings, so they are replaced by their non-feeling forms.
 */
const FEELING_OVERLAP_TERMS: Record<string, string | null> = {
  "sleep(?:y|ing|less)?": "sleep(?:ing|less)?",
  "focus(?:ed)?": null,
  "calm(?:ing)?": "calming",
}

/** Extra health, treatment and condition words beyond the compliance vocabulary. */
const EXTRA_HEALTH_TERMS = [
  "sex(?:y|es|ier|iest)?", "medications?", "medicines?", "sleepless(?:ness)?", "cancers?", "adhd", "ptsd", "cramps?", "spasms?",
  "epilep(?:sy|tic)", "diabet(?:es|ic)", "disorders?", "diseases?", "illness(?:es)?", "sick(?:ness)?", "ill", "ailments?",
  "conditions?", "symptoms?", "diagnos(?:is|ed|es)", "prescri(?:be|bed|ption|ptions)", "doctors?", "patients?",
]

/** Health terms as regex fragments: the repo's compliance vocabulary (minus feeling overlaps) plus the extras. */
export const HEALTH_TERM_FRAGMENTS: string[] = [
  ...HEALTH_CLAIM_TERMS.flatMap((term) => {
    if (!(term in FEELING_OVERLAP_TERMS)) return [term]
    const replacement = FEELING_OVERLAP_TERMS[term]
    return replacement ? [replacement] : []
  }),
  ...EXTRA_HEALTH_TERMS,
]

/** Suppress all feeling interpretation when a query asks about health or treatment. */
export const HEALTH_INTENT = new RegExp(`\\b(?:${DENIED_FEELINGS.join("|")}|${HEALTH_TERM_FRAGMENTS.join("|")}|(?:un)?health(?:y|ier|iest|ily|ful(?:ly|ness)?)?|wellness(?:es)?|well(?:\\s+)?being|arous(?:al|e|es|ed|ing)|sexual(?:ly|ity)?|pain(?:s|ful|fully)?|anxiet(?:y|ies)|anxious(?:ly|ness)?|insomnia(?:cs?)?|nause(?:a|ous|ated|ating)|stress(?:es|ed|ing|ful|fully)?|depress(?:ion|ions|ed|ing|ive)?|medical(?:ly)?|medicinal(?:ly)?|inflammat(?:ion|ions|ory)|headaches?|migraines?|appetites?|treat(?:s|ed|ing|ments?)?|therapeutic(?:s|ally)?|therap(?:y|ies)|relief|reliev(?:e|es|ed|ing)|cur(?:e|es|ed|ing)|heal(?:s|ed|ing)?|help(?:s|ed|ing|ful)?)\\b`, "i")

/**
 * The ordinary search's effect words: set aside as `unmapped`, never searched as text, exactly the list the
 * search used before feelings existed. The ORDINARY search reads only this list.
 */
export const ORDINARY_EFFECT_WORDS: ReadonlySet<string> = new Set([
  "sleep",
  "sleepy",
  "sleeping",
  "insomnia",
  "relax",
  "relaxing",
  "relaxed",
  "relaxation",
  "calm",
  "calming",
  "chill",
  "energy",
  "energetic",
  "energizing",
  "focus",
  "focused",
  "creative",
  "creativity",
  "pain",
  "anxiety",
  "stress",
  "stressed",
  "appetite",
  "munchies",
  "mood",
  "happy",
  "euphoric",
  "uplifting",
  "giggly",
  "couchlock",
  "medical",
  "medicinal",
  "relief",
  "nausea",
  "depression",
  "inflammation",
  "headache",
  "migraine",
])

/**
 * Effect words as the FEELING DECISION sees them: the ordinary list plus every feeling synonym, including
 * feelings absent from the catalog. Used only to decide whether a feeling may apply, never to change what is searched.
 */
export const EFFECT_WORDS: ReadonlySet<string> = new Set([...Object.keys(FEELING_SYNONYMS), ...ORDINARY_EFFECT_WORDS])

/** Words that signal a request rather than a product name. */
export const INTENT_WORDS = new Set([
  "for",
  "something",
  "anything",
  "like",
  "similar",
  "good",
  "best",
  "nice",
  "gift",
  "party",
  "friends",
  "friend",
  "beginner",
  "beginners",
  "newbie",
  "first",
  "tonight",
  "weekend",
  "morning",
  "night",
  "daily",
  "recommend",
  "recommendation",
  "suggest",
  "want",
  "need",
  "looking",
  "cheaper",
  "stronger",
  "better",
  "than",
  "without",
  "not",
  "but",
  "instead",
])

/**
 * Words that say "not this": exclusion, refusal, opposition. They never count as a catalog word and never
 * sit beside a feeling (apostrophes are folded out, so "don't" is "dont").
 */
export const NEGATION_WORDS = new Set([
  "not", "no", "nope", "without", "never", "less", "than", "except", "excepting", "unless", "non", "nor", "neither",
  "dont", "cant", "cannot", "wont", "isnt", "arent", "wasnt", "werent", "doesnt", "didnt", "shouldnt", "wouldnt",
  "couldnt", "havent", "hasnt", "hadnt", "aint", "nothing", "none", "nobody", "avoid", "avoiding", "minus", "free",
  "exclude", "excluding", "excludes", "excluded", "besides", "opposite", "against", "versus", "vs", "anti", "lacking",
  "lacks", "lack", "absent", "sans", "off", "other", "otherwise", "hate", "dislike",
  // opposition, comparison, removal and distance words ("relaxed zero sleepy", "relaxed unlike sleepy")
  "unlike", "rather", "zero", "skip", "skips", "skipped", "skipping", "ditch", "ditches", "ditched", "ditching",
  "remove", "removes", "removed", "removing", "ignore", "ignores", "ignored", "ignoring", "forget", "forgets",
  "forgot", "forgetting", "outside", "beyond", "devoid", "fewer", "lower", "weaker", "opposed",
])

/** Filler removed from the text remainder. */
export const FILLER_WORDS = new Set([
  "show",
  "find",
  "get",
  "give",
  "looking",
  "look",
  "want",
  "need",
  "something",
  "anything",
  "some",
  "good",
  "nice",
  "best",
  "great",
  "product",
  "products",
  "options",
  "option",
  "stuff",
  "thing",
  "things",
  "please",
  "pls",
  "me",
  "my",
  "i",
  "im",
  "is",
  "are",
  "can",
  "you",
  "have",
  "got",
  "do",
  "does",
  "what",
  "which",
  "where",
  "how",
  "your",
  "us",
  "we",
  "would",
  "like",
  "love",
  "just",
  "only",
  "also",
  "very",
  "really",
  "pretty",
  "kind",
  "type",
  "types",
  "sort",
  "one",
  "ones",
  "be",
  "been",
  "that",
  "this",
  "these",
  "those",
  "it",
])

/** Instant-layer search terms a word expands to (besides itself). */
export function expansionTerms(word: string, sizeKeys: boolean = true): string[] {
  const out: string[] = []
  const entry = lookupCatalogWord(word)
  if (entry) {
    out.push(...(entry.categories ?? []), ...(entry.subcategories ?? []), ...(entry.terms ?? []))
  }
  const size = sizeOfWord(word)
  if (size && sizeKeys) {
    out.push(size)
  }
  return out
}
