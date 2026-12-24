// Controlled vocabulary for effects and terpenes. Terms are stored lowercase
// with underscores between words ("body_high"). Anything outside the lists is
// still accepted but flagged, so the lists can grow from real data.

export const EFFECT_VOCABULARY = [
  "relaxed",
  "calm",
  "happy",
  "euphoric",
  "uplifted",
  "energetic",
  "creative",
  "focused",
  "motivated",
  "social",
  "talkative",
  "giggly",
  "sleepy",
  "sedated",
  "hungry",
  "tingly",
  "aroused",
  "body_high",
  "head_high",
  "couch_lock",
] as const

export const TERPENE_VOCABULARY = [
  "myrcene",
  "limonene",
  "caryophyllene",
  "pinene",
  "alpha_pinene",
  "beta_pinene",
  "linalool",
  "humulene",
  "terpinolene",
  "ocimene",
  "bisabolol",
  "valencene",
  "nerolidol",
  "guaiol",
  "camphene",
  "borneol",
  "eucalyptol",
  "geraniol",
  "terpineol",
  "phellandrene",
  "carene",
  "sabinene",
  "farnesene",
  "fenchol",
  "cedrene",
] as const

const EFFECT_SYNONYMS: Record<string, string> = {
  uplifting: "uplifted",
  upbeat: "uplifted",
  relaxing: "relaxed",
  relaxation: "relaxed",
  relax: "relaxed",
  chill: "relaxed",
  calming: "calm",
  energizing: "energetic",
  energising: "energetic",
  energy: "energetic",
  creativity: "creative",
  focus: "focused",
  focusing: "focused",
  motivation: "motivated",
  sociable: "social",
  chatty: "talkative",
  giggles: "giggly",
  euphoria: "euphoric",
  happiness: "happy",
  sleep: "sleepy",
  sleepiness: "sleepy",
  drowsy: "sleepy",
  sedating: "sedated",
  sedation: "sedated",
  munchies: "hungry",
  appetite: "hungry",
  arousing: "aroused",
  tingles: "tingly",
  body_buzz: "body_high",
  head_buzz: "head_high",
  couchlock: "couch_lock",
}

const TERPENE_SYNONYMS: Record<string, string> = {
  beta_caryophyllene: "caryophyllene",
  b_caryophyllene: "caryophyllene",
  trans_caryophyllene: "caryophyllene",
  beta_myrcene: "myrcene",
  b_myrcene: "myrcene",
  d_limonene: "limonene",
  delta_limonene: "limonene",
  a_pinene: "alpha_pinene",
  b_pinene: "beta_pinene",
  alpha_humulene: "humulene",
  a_humulene: "humulene",
  alpha_bisabolol: "bisabolol",
  a_bisabolol: "bisabolol",
  delta_3_carene: "carene",
  "3_carene": "carene",
  alpha_terpineol: "terpineol",
  trans_nerolidol: "nerolidol",
  cis_nerolidol: "nerolidol",
  beta_ocimene: "ocimene",
  alpha_phellandrene: "phellandrene",
  beta_farnesene: "farnesene",
}

const GREEK: Record<string, string> = {
  "α": "alpha",
  "β": "beta",
  "δ": "delta",
  "γ": "gamma",
}

export type VocabKind = "effects" | "terpenes"

export function slugifyTerm(raw: string): string {
  let text = raw.normalize("NFKC")
  for (const [greek, latin] of Object.entries(GREEK)) {
    text = text.split(greek).join(`${latin}_`)
  }
  return text
    .toLowerCase()
    .trim()
    .replace(/[\s\-/.]+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
}

const SETS: Record<VocabKind, Set<string>> = {
  effects: new Set<string>(EFFECT_VOCABULARY),
  terpenes: new Set<string>(TERPENE_VOCABULARY),
}

const SYNONYMS: Record<VocabKind, Record<string, string>> = {
  effects: EFFECT_SYNONYMS,
  terpenes: TERPENE_SYNONYMS,
}

export type NormalisedTerm = {
  input: string
  term: string
  known: boolean
  // True when a synonym was replaced ("uplifting" -> "uplifted").
  synonym: boolean
}

export function normaliseTerm(kind: VocabKind, raw: string): NormalisedTerm | null {
  const slug = slugifyTerm(raw)
  if (!slug) {
    return null
  }
  const term = SYNONYMS[kind][slug] ?? slug
  return {
    input: raw.trim(),
    term,
    known: SETS[kind].has(term),
    synonym: term !== slug,
  }
}

// Splits a cell such as "relaxed; Uplifting, body high" into raw terms.
export function splitTerms(value: string | string[]): string[] {
  const parts = Array.isArray(value) ? value : value.split(/[;,|\n]/)
  return parts.map((part) => String(part).trim()).filter(Boolean)
}

export type NormalisedList = {
  terms: string[]
  unknown: string[]
  renamed: Array<{ from: string; to: string }>
  duplicates: string[]
}

export function normaliseTermList(
  kind: VocabKind,
  value: string | string[]
): NormalisedList {
  const terms: string[] = []
  const unknown: string[] = []
  const renamed: Array<{ from: string; to: string }> = []
  const duplicates: string[] = []
  for (const raw of splitTerms(value)) {
    const result = normaliseTerm(kind, raw)
    if (!result) {
      continue
    }
    if (terms.includes(result.term)) {
      duplicates.push(result.term)
      continue
    }
    terms.push(result.term)
    if (!result.known) {
      unknown.push(result.term)
    }
    if (result.synonym) {
      renamed.push({ from: raw, to: result.term })
    }
  }
  return { terms, unknown, renamed, duplicates }
}

// ---- strain type -----------------------------------------------------------

// Existing data uses loose values ("indica-leaning", "balanced-hybrid", "-").
// Dominant / leaning values map to the family they lean toward.
export function normaliseStrainType(raw: string): string | null {
  const text = raw
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/[\s_]+/g, "-")
  if (["indica", "sativa", "hybrid", "cbd"].includes(text)) {
    return text
  }
  if (/^indica-(dominant|leaning|heavy)$/.test(text)) {
    return "indica"
  }
  if (/^sativa-(dominant|leaning|heavy)$/.test(text)) {
    return "sativa"
  }
  if (/^(balanced-hybrid|balanced|hybrid-balanced|50-50)$/.test(text)) {
    return "hybrid"
  }
  if (/^(indica|sativa)-hybrid$|^hybrid-(indica|sativa)$/.test(text)) {
    return "hybrid"
  }
  if (/^(high-cbd|cbd-dominant|cbd-rich)$/.test(text)) {
    return "cbd"
  }
  return null
}
