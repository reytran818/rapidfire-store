import type { CoaExtraction } from "./normalise"
import { nameSimilarity, normaliseBatchId } from "./similarity"

// Bulk mode: which product does this certificate belong to? Only ever a
// SUGGESTION. Staff confirm the product before a preview can be saved.

export type MatchCandidate = {
  id: string
  title: string
  handle: string
  batch_ids: string[]
}

export type MatchSuggestion = {
  product_id: string
  title: string
  handle: string
  score: number
  by: "batch_id" | "name"
  reason: string
}

export const SUGGEST_MIN_SCORE = 0.45

export function suggestProducts(
  extraction: CoaExtraction,
  products: MatchCandidate[],
  limit = 5
): MatchSuggestion[] {
  const out = new Map<string, MatchSuggestion>()
  const batch = normaliseBatchId(extraction.batch_id?.value)
  if (batch) {
    for (const product of products) {
      if (product.batch_ids.some((id) => normaliseBatchId(id) === batch)) {
        out.set(product.id, {
          product_id: product.id,
          title: product.title,
          handle: product.handle,
          score: 1,
          by: "batch_id",
          reason: `Batch ${extraction.batch_id?.value} is on file for this product`,
        })
      }
    }
  }
  const sample = extraction.sample_name?.value
  if (sample) {
    for (const product of products) {
      if (out.has(product.id)) {
        continue
      }
      const score = Math.max(
        nameSimilarity(sample, product.title),
        nameSimilarity(sample, product.handle.replace(/-/g, " "))
      )
      if (score >= SUGGEST_MIN_SCORE) {
        out.set(product.id, {
          product_id: product.id,
          title: product.title,
          handle: product.handle,
          score: Math.min(score, 0.99),
          by: "name",
          reason: `Name similar to "${sample}" (${Math.round(score * 100)}%)`,
        })
      }
    }
  }
  return [...out.values()]
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, limit)
}
