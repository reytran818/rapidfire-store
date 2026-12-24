import { nameSimilarity } from "../coa/similarity"

// "Does this product already exist?" Checked before a draft is created, so
// staff can update the existing listing instead of making a second one.
// Deterministic: same handle, or the same brand and a very similar name.
// Many strain and flavour names are shared across brands ("Blue Raspberry"),
// so without a brand on both sides only a near-identical name counts.

export type CatalogEntry = {
  id: string
  title: string
  handle: string
  status: string
  thumbnail: string | null
  brands: string[]
}

export type DuplicateCandidate = {
  product_id: string
  title: string
  handle: string
  status: string
  thumbnail: string | null
  score: number
  reason: "same_handle" | "same_brand_and_name" | "same_name"
  message: string
}

export const SAME_BRAND_NAME_SCORE = 0.85
export const NAME_ONLY_SCORE = 0.95

export function findDuplicates(
  input: { title: string; handle: string; brand_slug: string | null },
  catalog: CatalogEntry[],
  limit = 5
): DuplicateCandidate[] {
  const out: DuplicateCandidate[] = []
  for (const product of catalog) {
    const base = { product_id: product.id, title: product.title, handle: product.handle, status: product.status, thumbnail: product.thumbnail }
    if (product.handle === input.handle) {
      out.push({ ...base, score: 1, reason: "same_handle", message: `The handle "${input.handle}" is already used.` })
      continue
    }
    const score = nameSimilarity(input.title, product.title)
    const sameBrand = Boolean(input.brand_slug) && product.brands.includes(input.brand_slug as string)
    if (sameBrand && score >= SAME_BRAND_NAME_SCORE) {
      out.push({ ...base, score, reason: "same_brand_and_name", message: "Same brand and a very similar name." })
    } else if ((!input.brand_slug || !product.brands.length) && score >= NAME_ONLY_SCORE) {
      out.push({ ...base, score, reason: "same_name", message: "A product with nearly the same name exists (brand unknown)." })
    }
  }
  return out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, limit)
}
