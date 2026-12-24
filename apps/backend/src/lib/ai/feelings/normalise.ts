import { ALLOWED_FEELINGS, DENIED_FEELINGS, type FeelingsInput, type FeelingsSuggestion } from "./schema"

export function feelingsInput(input: FeelingsInput): FeelingsInput {
  return { title: input.title, strain_type: input.strain_type, brand: input.brand, category: input.category, lineage: input.lineage, subcategory: input.subcategory }
}

export function normaliseFeelings(raw: string[]): { terms: string[]; reason: string | null } {
  const forbidden = new RegExp(`\\b(${DENIED_FEELINGS.join("|")})\\b`, "i")
  if (raw.some((term) => forbidden.test(term.replace(/_/g, " ")))) {
    return { terms: [], reason: "The suggestion contained a sexual, medical or health term and was refused." }
  }
  const allowed = new Set<string>(ALLOWED_FEELINGS)
  const terms = [...new Set(raw.map((term) => term.trim().toLowerCase()).filter((term) => allowed.has(term)))].slice(0, 5)
  return terms.length >= 2 ? { terms, reason: null } : { terms: [], reason: "The model did not return at least two allowed feelings." }
}

export function feelingsProvenance(terms: string[], suggestion?: FeelingsSuggestion | null) {
  const matches = terms.length >= 2 && suggestion && JSON.stringify(terms) === JSON.stringify(suggestion.terms)
  return matches
    ? { effects_source: "ai_suggested" as const, effects_suggested_at: suggestion.suggested_at, effects_model: suggestion.model }
    : { effects_source: "staff" as const, effects_suggested_at: null, effects_model: null }
}
