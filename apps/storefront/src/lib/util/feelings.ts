import type { CatalogItem } from "@lib/data/catalog"

// Public counterpart of the backend's reviewed EFFECT_VOCABULARY subset.
// New vocabulary terms require review before either list grows.
export const FEELINGS = [
  "relaxed", "calm", "happy", "euphoric", "uplifted", "energetic", "creative",
  "focused", "motivated", "social", "talkative", "giggly", "sleepy", "sedated",
  "hungry", "tingly", "body_high", "head_high", "couch_lock",
] as const

const allowed = new Set<string>(FEELINGS)
export const FEELINGS_AI_NOTE = "Typical for this strain type. Not lab tested."

export function catalogFeelings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return Array.from(new Set(value.filter((term): term is string => typeof term === "string" && allowed.has(term))))
}

export const feelingLabel = (value: string) => {
  const text = value.replace(/_/g, " ")
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function feelingRail(items: CatalogItem[]) {
  const counts = new Map<string, number>()
  items.forEach((item) => catalogFeelings(item.feelings).forEach((term) => counts.set(term, (counts.get(term) ?? 0) + 1)))
  return Array.from(counts, ([value, count]) => ({ value, label: feelingLabel(value), count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, 6)
}

export function hasAiFeelings(items: CatalogItem[], terms?: string[]) {
  return items.some((item) => item.feelingsSource === "ai_suggested" && catalogFeelings(item.feelings).some((term) => !terms || terms.includes(term)))
}
