import { ALLOWED_FEELINGS } from "../ai/feelings/schema"

const allowed = new Set<string>(ALLOWED_FEELINGS)

/** Saved, reviewed terms only. Unknown, medical and sexual terms fail closed. */
export function catalogFeelings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return Array.from(new Set(value.filter((term): term is string => typeof term === "string" && allowed.has(term))))
}
