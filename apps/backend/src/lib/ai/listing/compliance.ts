import { HEALTH_CLAIM_TERMS } from "./health-terms"
import { checkGrounding } from "./grounding"
import type { ListingFactsRead } from "./normalise"

// Deterministic compliance check for listing copy, from the California "Do
// not say" list in docs/product-marketing-context.md (BPC 26150-26156,
// 4 CCR 15040, 17408). It runs on every model answer BEFORE staff see it,
// and again on whatever staff save.
//
// Severities:
// - block: never allowed in listing copy (health or effect claims, potency,
//   anything appealing to under-21s, superlatives, prices and deals, delivery
//   or stock claims, the 21+ rule, candy/snack/soda brands outside the title,
//   strain type paired with a time of day, invented numbers in model text).
//   Saving is refused while one is present.
// - flag: allowed only when staff know the label or the catalog backs it
//   (quality/process words such as "indoor", origin claims, length, numbers a
//   person typed that are not in the facts). Saving needs an explicit
//   acknowledgement.
// Model output is stricter still: every sentence with ANY violation is cut
// before staff see the draft (and listed as removed), and if too little is
// left the description falls back to a plain sentence built from the facts.
//
// Names and the title:
// - Names the catalog ALREADY uses (the product's existing brand, its
//   category and tier labels) are masked first, everywhere.
// - The product's title is never trusted just because it is the title (staff
//   type it; the model reads it off a label). It gets its own check first
//   (checkTitle). Only a title with no block is masked, and only its FIRST
//   occurrence in each text: a strain name like "Purple Nerds" may be stated
//   once, neutrally, as the product's name (docs/product-marketing-context.md
//   sections 4 and 6), never repeated or played on.
// - The title's numbers never count as facts: "100" in a title does not
//   ground "100" in the copy.

export type RuleId =
  | "health_claim"
  | "effect_claim"
  | "strain_type_effect"
  | "potency_claim"
  | "child_appeal"
  | "other_brand"
  | "superlative"
  | "price_or_deal"
  | "delivery_or_stock"
  | "age_rule"
  | "quality_claim"
  | "origin_claim"
  | "formatting"
  | "ungrounded_number"
  | "length"

export type Severity = "block" | "flag"

export type Violation = {
  rule: RuleId
  severity: Severity
  match: string
  message: string
}

type Rule = { id: RuleId; severity: Severity; message: string; pattern: RegExp }

const words = (list: string[]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${list.join("|")})(?![\\p{L}\\p{N}])`, "giu")

export const RULES: Rule[] = [
  {
    id: "health_claim",
    severity: "block",
    message: "Health, medical or therapeutic claim (BPC 26154).",
    pattern: words(HEALTH_CLAIM_TERMS),
  },
  {
    id: "effect_claim",
    severity: "block",
    message: "Describes an effect on the body or mind (BPC 26154; no effect data exists).",
    pattern: words([
      "relax(?:ing|ed|ation)?", "energi[sz](?:e|es|ed|ing)", "energy", "uplift(?:s|ed|ing)?", "euphori(?:a|c)",
      "creative", "creativity", "couch[- ]?lock(?:ed)?", "sedat(?:e|ed|ing|ive)", "stoned", "buzz(?:ed|y)?",
      "giggl(?:e|es|y)", "happ(?:y|iness)", "chill(?:ed|ing)?", "mellow", "clear[- ]headed", "cerebral",
      "psychoactive", "intoxicat(?:e|ed|ing)", "body high", "head high", "heady", "get(?:s|ting)? high", "high",
      "effects?", "experience",
    ]),
  },
  {
    id: "strain_type_effect",
    severity: "block",
    message: "Pairs the product with a time of day or occasion (strain type is a classification only).",
    pattern: words([
      "evening", "daytime", "day[- ]time", "night(?:time|[- ]time)?", "morning", "bedtime", "wake and bake",
      "after work", "weekend", "afternoon",
    ]),
  },
  {
    id: "potency_claim",
    severity: "block",
    message: "Potency or dosing claim; package potency is not lab data and never goes in copy.",
    pattern: words([
      "thca?", "potent", "potency", "strong(?:er|est)?", "strength", "mild(?:er)?", "fast[- ]acting",
      "long[- ]lasting", "dos(?:e|es|ing|age)", "start low", "milligrams?", "\\d+(?:\\.\\d+)?\\s?(?:%|mg)",
      "percent", "cannabinoids?",
    ]),
  },
  {
    id: "child_appeal",
    severity: "block",
    message: "Could appeal to people under 21, or describes taste (4 CCR 15040, BPC 26152(e)(f)).",
    pattern: words([
      "cand(?:y|ies)", "kand(?:y|ies)", "sweet(?:s|ness|er|est)?", "sugar(?:y)?", "fruity", "treats?", "snacks?",
      "goodies", "yummy", "tasty", "delicious", "fun", "playful", "colou?rful", "cartoons?", "characters?",
      "kids?", "child(?:ren)?", "school", "part(?:y|ies)", "desserts?", "cereal", "sodas?", "lollipops?",
      "juicy", "flavou?r(?:s|ful|ed)?", "tastes?", "tasting", "mouth[- ]watering", "toys?",
    ]),
  },
  {
    id: "other_brand",
    severity: "block",
    message: "Names a candy, snack or soft-drink brand (only the title may contain one, stated once).",
    pattern: words([
      "skittles", "zkittlez?", "starburst", "nerds", "warheads", "oreos?", "cheetos", "doritos", "takis", "haribo",
      "sour patch", "jolly ranchers?", "fruity pebbles", "froot loops", "cap'?n crunch", "lucky charms",
      "coca[- ]cola", "coke", "pepsi", "sprite", "fanta", "mountain dew", "gatorade", "red bull", "hershey'?s?",
      "reese'?s?", "twix", "snickers", "m&m'?s?", "kit ?kat", "pop rocks", "airheads", "laffy taffy", "ring pops?",
      "jell-?o", "kool-?aid", "capri sun", "twinkies?", "pop-?tarts?", "gushers", "trolli", "life ?savers",
      "tootsie", "dum dums", "blow pops?", "hubba bubba", "bubblicious",
    ]),
  },
  {
    id: "superlative",
    severity: "block",
    message: "Superlative or comparison (BPC 26151(d), 26152(a)).",
    pattern: words([
      "best", "finest", "number one", "no\\. ?1", "#1", "better than", "unlike other", "the only", "unmatched",
      "world[- ]class", "ultimate", "perfect(?:ly)?", "ideal(?:ly)?", "greatest", "most popular", "top[- ]rated",
      "elite", "legendary", "incredible", "amazing", "unbeatable", "unrivall?ed", "leading", "superior",
      "exceptional", "outstanding", "must[- ]have", "go[- ]to",
    ]),
  },
  {
    id: "price_or_deal",
    severity: "block",
    message: "Price, deal, popularity or scarcity claim (BPC 26153, 4 CCR 15040).",
    pattern: words([
      "price[ds]?", "pricing", "\\$\\s?\\d+", "discounts?", "deals?", "free", "bundles?", "sav(?:e|es|ing|ings)",
      "limited(?: time| edition)?", "while supplies last", "sale", "on sale", "value", "cheap(?:er|est)?",
      "affordable", "bargain", "popular", "bestsell(?:er|ers|ing)", "best-sell(?:er|ers|ing)", "favou?rites?",
      "ratings?", "reviews?", "rated", "last chance", "rare", "exclusive(?:ly)?", "hurry", "don'?t miss",
      "giveaway", "bogo", "buy one",
    ]),
  },
  {
    id: "delivery_or_stock",
    severity: "block",
    message: "Delivery, stock or ordering claim (not product information).",
    pattern: words([
      "deliver(?:y|ed|s|ing)?", "shipping", "ship(?:s|ped)?", "same[- ]day", "doorstep", "order now", "in stock",
      "sold out", "restock(?:ed)?", "available now", "act fast",
    ]),
  },
  {
    id: "age_rule",
    severity: "block",
    message: "Mentions the 21+ age rule; that is a checkout rule, not product copy.",
    pattern: words(["21\\s?\\+", "21 and (?:over|older|up)", "under 21", "minors?", "adults? only", "adult[- ]use", "of age"]),
  },
  {
    id: "quality_claim",
    severity: "flag",
    message: "Quality, purity or process claim: only if the label or a certificate backs it (BPC 26151(d), 26062).",
    pattern: words([
      "safe(?:ly|ty)?", "clean", "pure", "purity", "natural(?:ly)?", "organic", "pesticide[- ]free",
      "residue[- ]free", "lab[- ]tested", "tested", "third[- ]party", "certified", "quality", "top[- ]shelf",
      "premium", "craft(?:ed)?", "hand[- ]?trimmed", "hand[- ]?crafted", "small[- ]batch", "sun[- ]?grown",
      "indoor", "outdoor", "greenhouse", "artisan(?:al)?", "exotic", "gourmet", "fresh", "solventless",
      "full[- ]spectrum", "live resin", "live rosin", "terpenes?", "terps",
    ]),
  },
  {
    id: "origin_claim",
    severity: "flag",
    message: "Origin or appellation claim: only if the label says so (BPC 26063, 26152(c)).",
    pattern: words([
      "california", "cali", "humboldt", "mendocino", "trinity", "emerald triangle", "socal", "norcal",
      "grown in", "made in", "sonoma", "oakland", "los angeles", "bay area", "local(?:ly)?",
    ]),
  },
]

const POTENCY_MESSAGE = RULES.find((r) => r.id === "potency_claim")!.message
const EMOJI = /\p{Extended_Pictographic}/u
const MARKDOWN = /(^|\n)\s*(#{1,6}\s|[-*+]\s|>\s)|\*\*|__|`/

export type CopyKind = "description" | "subtitle" | "alt_text"

export type CheckContext = {
  // Facts every number must come from (never the title; see withoutTitle).
  facts: unknown
  // Names the catalog already uses, masked before the word rules run.
  names: Array<string | null | undefined>
  // The product's name, masked at its first occurrence only. Set it only for
  // a title that passed checkTitle with no block.
  title?: string | null
  // A CBD strain type may say "CBD".
  cbd_type?: boolean
  // Model text: invented numbers block. Staff text: they are only flagged.
  source: "model" | "staff"
}

const LIMITS: Record<CopyKind, { words?: number; chars?: number }> = {
  description: { words: 90 },
  subtitle: { chars: 80 },
  alt_text: { chars: 125 },
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function namePattern(name: string, flags: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, flags)
}

/**
 * Replaces catalog names with a neutral token so the word rules skip them.
 * `once` (the product's title) is replaced at its first occurrence only.
 */
export function maskNames(text: string, names: Array<string | null | undefined>, once?: string | null): string {
  let out = text
  const title = (once ?? "").trim()
  if (title.length >= 2) {
    out = out.replace(namePattern(title, "iu"), "NAME")
  }
  const sorted = [...new Set(names.map((n) => (n ?? "").trim()).filter((n) => n.length >= 2))].sort(
    (a, b) => b.length - a.length
  )
  for (const name of sorted) {
    out = out.replace(namePattern(name, "giu"), "NAME")
  }
  return out
}

/** Facts for the number check: everything except the title. */
export function withoutTitle(facts: unknown): unknown {
  if (!facts || typeof facts !== "object" || Array.isArray(facts)) return facts
  const rest = { ...(facts as Record<string, unknown>) }
  delete rest.title
  delete rest.staff_title
  delete rest.current_title
  return rest
}

// In a title, these candy, taste or brand words are part of many strain names
// ("Candy Fumez", "Purple Nerds", "Sweet Tooth"): allowed once as the name, but
// flagged so staff confirm it (and counsel can review, section 6). Every other
// rule blocks in a title as in copy: a name cannot carry a health, effect,
// potency, superlative, price, delivery or age claim, or youth framing.
const TITLE_NAME_WORD =
  /^(?:cand(?:y|ies)|kand(?:y|ies)|sweet(?:s|ness|er|est)?|sugar(?:y)?|fruity|juicy|treats?|snacks?|desserts?|cereal|sodas?|lollipops?|flavou?r(?:s|ful|ed)?)$/i

const TITLE_NAME_MESSAGE =
  "The name sounds like candy, a snack or a taste. It may be stated once as the product's name, never described or repeated; confirm it is the name printed on the package."
const TITLE_BRAND_MESSAGE =
  "The name contains a candy, snack or soft-drink brand. It may be stated once as the product's name; counsel decides whether such names can stay."

/**
 * The title's own check, with every rule. Only catalog names that already
 * exist are masked (the product's existing brand, category, tier label); the
 * title itself never is. Blocks: refuse to save, and the title is not masked
 * in the copy. Flags: a candy-sounding or branded strain name, quality and
 * origin words; allowed once acknowledged.
 */
export function checkTitle(title: string, ctx: { names: Array<string | null | undefined>; cbd_type?: boolean }): Violation[] {
  const violations: Violation[] = []
  const masked = maskNames(title, ctx.names)
  for (const rule of RULES) {
    rule.pattern.lastIndex = 0
    for (const match of masked.matchAll(rule.pattern)) {
      const found = match[0]
      if (rule.id === "other_brand") {
        violations.push({ rule: rule.id, severity: "flag", match: found, message: TITLE_BRAND_MESSAGE })
      } else if (rule.id === "child_appeal" && TITLE_NAME_WORD.test(found)) {
        violations.push({ rule: rule.id, severity: "flag", match: found, message: TITLE_NAME_MESSAGE })
      } else {
        violations.push({ rule: rule.id, severity: rule.severity, match: found, message: rule.message })
      }
    }
  }
  if (!ctx.cbd_type) {
    for (const match of masked.matchAll(/(?<![\p{L}\p{N}])cbda?(?![\p{L}\p{N}])/giu)) {
      violations.push({
        rule: "potency_claim",
        severity: "flag",
        match: match[0],
        message: "The name mentions CBD but the product is not listed as a CBD type. Confirm it is the printed name.",
      })
    }
  }
  if (/[—–!]/.test(title) || EMOJI.test(title) || MARKDOWN.test(title)) {
    violations.push({
      rule: "formatting",
      severity: "block",
      match: (title.match(/[—–!]|\p{Extended_Pictographic}|\*\*|__|`/u) ?? [""])[0],
      message: "No emoji, exclamation marks, em dashes or markdown.",
    })
  }
  const seen = new Set<string>()
  return violations.filter((v) => {
    const key = `${v.rule}:${v.match.toLowerCase()}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Fixes what can be fixed without changing meaning: em/en dashes, "!", emoji, markdown, spaces. */
export function sanitiseCopy(text: string): string {
  return text
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/!+/g, ".")
    .replace(/\p{Extended_Pictographic}️?/gu, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/(^|\n)\s*(#{1,6}|[-*+>])\s+/g, "$1")
    .replace(/\s+([.,;:])/g, "$1")
    .replace(/\.{2,}/g, ".")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, " ")
    .trim()
}

export function wordCount(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0
}

export function checkCopy(text: string, kind: CopyKind, ctx: CheckContext): Violation[] {
  const violations: Violation[] = []
  const masked = maskNames(text, ctx.names, ctx.title)
  for (const rule of RULES) {
    rule.pattern.lastIndex = 0
    for (const match of masked.matchAll(rule.pattern)) {
      const found = match[0]
      if (rule.id === "potency_claim" && /^cbd$/i.test(found) && ctx.cbd_type) {
        continue
      }
      violations.push({ rule: rule.id, severity: rule.severity, match: found, message: rule.message })
    }
  }
  // CBD is potency talk unless the product's type is CBD.
  if (!ctx.cbd_type) {
    for (const match of masked.matchAll(/(?<![\p{L}\p{N}])cbda?(?![\p{L}\p{N}])/giu)) {
      violations.push({ rule: "potency_claim", severity: "block", match: match[0], message: POTENCY_MESSAGE })
    }
  }
  if (/[—–!]/.test(text) || EMOJI.test(text) || MARKDOWN.test(text)) {
    violations.push({
      rule: "formatting",
      severity: "block",
      match: (text.match(/[—–!]|\p{Extended_Pictographic}|\*\*|__|`/u) ?? [""])[0],
      message: "No emoji, exclamation marks, em dashes or markdown.",
    })
  }
  const grounding = checkGrounding(masked, withoutTitle(ctx.facts))
  const numberSeverity: Severity = ctx.source === "model" ? "block" : "flag"
  for (const n of grounding.unknown_numbers) {
    violations.push({
      rule: "ungrounded_number",
      severity: numberSeverity,
      match: n,
      message: "This number is not in the product facts.",
    })
  }
  for (const w of grounding.number_words) {
    violations.push({
      rule: "ungrounded_number",
      severity: numberSeverity,
      match: w,
      message: "Write quantities from the facts as digits.",
    })
  }
  const limit = LIMITS[kind]
  if (limit.words && wordCount(text) > limit.words) {
    violations.push({
      rule: "length",
      severity: "flag",
      match: `${wordCount(text)} words`,
      message: `Longer than ${limit.words} words.`,
    })
  }
  if (limit.chars && text.length > limit.chars) {
    violations.push({
      rule: "length",
      severity: "flag",
      match: `${text.length} characters`,
      message: `Longer than ${limit.chars} characters.`,
    })
  }
  // One entry per rule + match.
  const seen = new Set<string>()
  return violations.filter((v) => {
    const key = `${v.rule}:${v.match.toLowerCase()}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function hasBlock(violations: Violation[]): boolean {
  return violations.some((v) => v.severity === "block")
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.?])\s+(?=[A-Z0-9"“(])/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export type CleanedCopy = {
  text: string
  removed: Array<{ sentence: string; violations: Violation[] }>
  violations: Violation[]
  fallback_used: boolean
}

/**
 * Model copy -> copy staff may see: sanitised, every sentence with any
 * violation removed, and a plain fallback when too little survives.
 */
export function cleanModelCopy(
  raw: string,
  kind: CopyKind,
  ctx: CheckContext,
  fallback: string
): CleanedCopy {
  const sanitised = sanitiseCopy(raw)
  const removed: CleanedCopy["removed"] = []
  const pieces = kind === "description" ? splitSentences(sanitised) : [sanitised]
  const kept: string[] = []
  for (const sentence of pieces) {
    const v = checkCopy(sentence, kind, ctx).filter((x) => x.rule !== "length")
    if (v.length) {
      removed.push({ sentence, violations: v })
    } else {
      kept.push(sentence)
    }
  }
  let text = kept.join(" ").trim()
  let fallbackUsed = false
  const tooShort = kind === "description" ? wordCount(text) < 8 : text.length < 3
  if (tooShort) {
    text = fallback
    fallbackUsed = true
  }
  // Word cap: drop whole sentences from the end.
  if (kind === "description") {
    const sentences = splitSentences(text)
    while (sentences.length > 1 && wordCount(sentences.join(" ")) > 90) {
      removed.push({ sentence: sentences.pop() as string, violations: [] })
    }
    text = sentences.join(" ")
  }
  return { text, removed, violations: checkCopy(text, kind, ctx), fallback_used: fallbackUsed }
}

// ---------------------------------------------------------------------------
// Photo warnings (for staff and the client's counsel; never blocks)
// ---------------------------------------------------------------------------

export type PhotoWarning = {
  code:
    | "not_product_packaging"
    | "multiple_products"
    | "under_21_appeal"
    | "universal_symbol_missing"
    | "universal_symbol_unclear"
    | "government_warning_missing"
    | "government_warning_unclear"
    | "label_unreadable"
    | "label_partly_legible"
    | "package_potency_unverified"
  severity: "warning" | "info"
  message: string
  image: number | null
}

const CONCERN_TEXT: Record<string, string> = {
  cartoon_or_character: "cartoon or character",
  candy_lookalike: "looks like candy",
  toy_imagery: "toy imagery",
  youth_styling: "youth styling",
  imitates_food_or_snack_brand: "looks like a food, snack or soda brand",
  depicts_person: "shows a person",
  other: "other feature",
}

export function photoWarnings(read: ListingFactsRead): PhotoWarning[] {
  const out: PhotoWarning[] = []
  if (!read.is_product_packaging) {
    out.push({
      code: "not_product_packaging",
      severity: "warning",
      message: "These photos do not look like packaged cannabis product. Nothing was read from them.",
      image: null,
    })
    return out
  }
  if (read.multiple_products) {
    out.push({
      code: "multiple_products",
      severity: "warning",
      message: "The photos seem to show more than one product. Only the product in photo 1 was read; split the photos.",
      image: null,
    })
  }
  for (const concern of read.packaging_concerns) {
    out.push({
      code: "under_21_appeal",
      severity: "warning",
      message: `Packaging may appeal to people under 21 (${CONCERN_TEXT[concern.kind] ?? concern.kind})${concern.description ? `: ${concern.description}` : "."} Check with counsel before listing (4 CCR 15040, BPC 26130(c)(1)).`,
      image: concern.image,
    })
  }
  if (read.universal_symbol.status === "not_visible") {
    out.push({
      code: "universal_symbol_missing",
      severity: "warning",
      message: "The California universal cannabis symbol is not visible in any photo. Check the package (4 CCR 17408).",
      image: null,
    })
  } else if (read.universal_symbol.status === "unclear") {
    out.push({
      code: "universal_symbol_unclear",
      severity: "info",
      message: "The universal cannabis symbol could not be confirmed from the photos.",
      image: read.universal_symbol.image,
    })
  }
  if (read.government_warning.status === "not_visible") {
    out.push({
      code: "government_warning_missing",
      severity: "warning",
      message: 'The "GOVERNMENT WARNING" text is not visible in any photo. Photograph the back of the package or check it.',
      image: null,
    })
  } else if (read.government_warning.status === "unclear") {
    out.push({
      code: "government_warning_unclear",
      severity: "info",
      message: "The government warning could not be confirmed from the photos.",
      image: read.government_warning.image,
    })
  }
  const legibility = read.photos.map((p) => p.label_legibility)
  if (legibility.length && legibility.every((l) => l === "unreadable" || l === "no_label_visible")) {
    out.push({
      code: "label_unreadable",
      severity: "warning",
      message: "No label is readable in these photos. Retake them closer, in good light, without glare.",
      image: null,
    })
  } else {
    for (const photo of read.photos.filter((p) => p.label_legibility === "unreadable" || p.label_legibility === "partly_legible")) {
      out.push({
        code: "label_partly_legible",
        severity: "info",
        message: `The label in photo ${photo.image} is ${photo.label_legibility === "unreadable" ? "unreadable" : "only partly legible"}.`,
        image: photo.image,
      })
    }
  }
  if (read.potency.length) {
    out.push({
      code: "package_potency_unverified",
      severity: "info",
      message:
        "The package prints potency. It is shown as an unverified suggestion only and is never saved as lab data; confirm it from the certificate of analysis on the Lab data page.",
      image: read.potency[0].image,
    })
  }
  return out
}
