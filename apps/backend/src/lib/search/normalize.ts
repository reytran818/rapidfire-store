// Text normalisation shared by the index builder and the query side, so a
// document and a query always fold to the same tokens.

/** Characters of a query the matching and the parser read. */
export const MAX_QUERY_CHARS = 120
/** Characters of a query the shopper-facing routes hand to the parser, so words past MAX_QUERY_CHARS are still seen. */
export const MAX_RAW_QUERY_CHARS = MAX_QUERY_CHARS * 8

/**
 * True when the query (before any folding) is longer than the matching cap: part of it is never matched, so the
 * parser cannot vouch for it. A feeling is not applied to such a query.
 */
export function queryTooLong(input: string): boolean {
  return input.trim().length > MAX_QUERY_CHARS
}

/** Lowercase, strip accents, turn punctuation into spaces (keeps . and / inside numbers). */
export function foldText(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['\u2018\u2019`]/g, "")
    .replace(/[^a-z0-9./$%]+/g, " ")
    // a dot or slash only survives between two alphanumerics (3.5, 1/8)
    .replace(/(^|[^a-z0-9])[./]+/g, "$1 ")
    .replace(/[./]+(?![a-z0-9])/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * Fold for document fields and titles: like foldText but also drops $ and %,
 * so "Pre-Rolls" and "pre rolls" compare equal.
 */
export function foldField(input: string | null | undefined): string {
  if (!input) {
    return ""
  }
  return foldText(input).replace(/[$%]/g, "").replace(/\s+/g, " ").trim()
}

/** "10 mg" -> "10mg", "3.5 grams" -> "3.5g", "1 oz" -> "1oz". */
function glueUnits(text: string): string {
  return text
    .replace(/(\d)\s+(mg|milligrams?)\b/g, "$1mg")
    .replace(/(\d)\s+(grams?|gms?|g)\b/g, "$1g")
    .replace(/(\d)\s+(oz|ounces?)\b/g, "$1oz")
}

/**
 * The one key both sides of the exact-title comparison use: a product title and a typed query fold to the same text
 * ("Candy 3.5 g" and "candy 3.5g", "98' Octane" and "98 octane"). foldField drops $ and %, glueUnits joins quantities.
 */
export function exactTitleKey(input: string | null | undefined): string {
  if (!input) return ""
  return glueUnits(foldField(input.slice(0, MAX_QUERY_CHARS * 2))).trim()
}

export function normalizeQuery(input: string): string {
  const folded = foldText(input.slice(0, MAX_QUERY_CHARS * 2))
  return glueUnits(folded).slice(0, MAX_QUERY_CHARS).trim()
}

/**
 * Whole words of the query that normalizeQuery cut off (its length caps), plus the word a cap cut in half.
 * Nothing the shopper typed may vanish unseen: the parser judges these like every other word.
 */
export function discardedQueryTokens(input: string): string[] {
  const kept = tokenize(normalizeQuery(input))
  const all = tokenize(glueUnits(foldText(input.slice(0, MAX_RAW_QUERY_CHARS))))
  const cutMidWord = kept.length > 0 && kept[kept.length - 1] !== all[kept.length - 1]
  return all.slice(cutMidWord ? kept.length - 1 : kept.length)
}

/** A raw-query word the feeling rule rejects, with the folded words it contributes to the search text. */
export type RawStray = { label: string; tokens: string[] }

const RAW_CLEAN_CHAR = /[A-Za-z0-9./$%'\u2018\u2019&,]/
const RAW_ALNUM = /[A-Za-z0-9]/
const MAX_RAW_STRAYS = 8
const MAX_RAW_LABEL = 24

/**
 * The raw query (before any folding) is clean when it is made only of ASCII letters, digits, spaces and the
 * characters . / $ % ' & , (curly apostrophes count as ') and a hyphen between two alphanumerics. Every whitespace-separated word that holds
 * anything else (a leading "-", "!", "~", "+", a non-ASCII letter, an emoji, a symbol, a comma, a bracket)
 * is returned, so the parser can refuse to turn a feeling into a filter: foldText deletes such characters,
 * which would otherwise hide a symbol or non-Latin negation ("relaxed -sleepy", "!relaxed", "не relaxed").
 * The whole input is scanned, past the query length cap.
 */
export function rawQueryStrays(input: string): RawStray[] {
  const out: RawStray[] = []
  const seen = new Set<string>()
  for (const word of input.split(/[ \t\r\n]+/)) {
    if (!word) continue
    let dirty = false
    for (let i = 0; i < word.length && !dirty; i++) {
      const ch = word[i]
      if (RAW_CLEAN_CHAR.test(ch)) continue
      if (ch === "-" && i > 0 && i < word.length - 1 && RAW_ALNUM.test(word[i - 1]) && RAW_ALNUM.test(word[i + 1])) continue
      dirty = true
    }
    if (!dirty) continue
    // Shown to the shopper in the explanation: bounded, and free of control and format characters.
    const label = Array.from(word.toLowerCase().replace(/\p{C}/gu, "")).slice(0, MAX_RAW_LABEL).join("") || "symbol"
    if (seen.has(label)) continue
    seen.add(label)
    out.push({ label, tokens: tokenize(foldText(word)) })
    if (out.length >= MAX_RAW_STRAYS) break
  }
  return out
}

/** Words that never help a catalog match. */
export const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "of",
  "for",
  "to",
  "in",
  "on",
  "with",
  "some",
  "any",
  "me",
  "my",
  "i",
  "is",
  "are",
  "it",
  "that",
  "this",
  "please",
  "pls",
])

export function tokenize(normalized: string): string[] {
  return normalized.split(" ").filter(Boolean)
}

/** Tokens that carry meaning (stop words removed), capped for query cost. */
export function contentTokens(normalized: string, max = 8): string[] {
  const all = tokenize(normalized).filter((t) => !STOP_WORDS.has(t))
  return all.slice(0, max)
}

/** Title Case for slugs such as "710-labs" -> "710 Labs". */
export function slugToLabel(slug: string, overrides: Record<string, string> = {}): string {
  if (overrides[slug]) {
    return overrides[slug]
  }
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => (w.length ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ")
}

export function slugify(input: string): string {
  return foldText(input).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

/** Damerau-free Levenshtein with an early exit once the distance exceeds `max`. */
export function editDistance(a: string, b: string, max = 2): number {
  if (a === b) {
    return 0
  }
  if (Math.abs(a.length - b.length) > max) {
    return max + 1
  }
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
      cur.push(v)
      if (v < rowMin) {
        rowMin = v
      }
    }
    if (rowMin > max) {
      return max + 1
    }
    prev = cur
  }
  return prev[b.length]
}

/** Allowed typos for a word of this length. */
export function typoBudget(len: number): number {
  if (len >= 8) {
    return 2
  }
  if (len >= 5) {
    return 1
  }
  return 0
}

/** True when `word` is `token`, starts with it (as-you-type), or is a close typo of it. */
export function wordMatches(token: string, word: string, allowPrefix = true): boolean {
  if (token === word) {
    return true
  }
  if (allowPrefix && token.length >= 2 && word.startsWith(token)) {
    return true
  }
  const budget = typoBudget(token.length)
  return budget > 0 && editDistance(token, word, budget) <= budget
}
