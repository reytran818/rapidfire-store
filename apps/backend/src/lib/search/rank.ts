// Ranking for the instant layer. Postgres retrieves candidates (full-text,
// prefix and trigram matches); this decides the order:
//
//   exact title > title starts with query > every word in the title
//   > brand > category / tier / strain / line / size > description only
//
// and, inside similar relevance, in-stock products first. An out-of-stock exact
// title still beats an in-stock partial match, because the shopper asked for
// that product by name.

import { exactTitleKey, tokenize, wordMatches } from "./normalize"
import type { QueryToken, SearchRow } from "./query"
import type { Hit, Sort } from "./types"

export const FIELD_WEIGHT = { title: 100, brand: 70, meta: 40, text: 15 } as const
const BONUS = { exact: 1000, prefix: 500, allInTitle: 200, inStock: 60, featured: 5 } as const

export type TitleMatch = "exact" | "prefix" | "all" | null

export type Ranked = {
  row: SearchRow
  score: number
  title_match: TitleMatch
  /** Share of query words found anywhere, 0..1. */
  coverage: number
}

function termInWords(term: string, words: string[], prefix: boolean): boolean {
  const parts = tokenize(term.toLowerCase().replace(/-/g, " "))
  if (parts.length === 0) {
    return false
  }
  return parts.every((part) => words.some((w) => wordMatches(part, w, prefix)))
}

function tokenInWords(token: QueryToken, words: string[]): boolean {
  return token.terms.some((term) => termInWords(term, words, token.prefix))
}

export function rankRows(rows: SearchRow[], tokens: QueryToken[], normalizedQuery: string): Ranked[] {
  // The exact and prefix checks use exactTitleKey on both sides, the same key as the rescue predicate
  // (filtersHideNamedProduct): "Candy 3.5 g" is stored as "candy 3.5 g" while the query is glued to "candy 3.5g".
  const queryKey = exactTitleKey(normalizedQuery)
  const n = Math.max(tokens.length, 1)
  return rows.map((row) => {
    const titleWords = tokenize(row.title_norm)
    const brandWords = tokenize(row.brand_text)
    const metaWords = tokenize(row.meta_text)
    let sum = 0
    let covered = 0
    let inTitle = 0
    tokens.forEach((token, i) => {
      const matched = row[`m${i}`] === true
      if (!matched) {
        return
      }
      covered += 1
      const fuzzy = token.fuzzy ?? 2
      if (tokenInWords(token, titleWords) || Number(row[`t${i}`] ?? 0) >= fuzzy) {
        sum += FIELD_WEIGHT.title
        inTitle += 1
      } else if (tokenInWords(token, brandWords) || Number(row[`b${i}`] ?? 0) >= fuzzy) {
        sum += FIELD_WEIGHT.brand
      } else if (tokenInWords(token, metaWords)) {
        sum += FIELD_WEIGHT.meta
      } else {
        // matched by description text or by trigram similarity alone
        sum += FIELD_WEIGHT.text + 15 * Math.min(1, Number(row[`w${i}`] ?? 0))
      }
    })

    let titleMatch: TitleMatch = null
    const titleKey = exactTitleKey(row.title ?? row.title_norm)
    if (queryKey && titleKey === queryKey) {
      titleMatch = "exact"
    } else if (queryKey && titleKey.startsWith(`${queryKey} `)) {
      titleMatch = "prefix"
    } else if (tokens.length > 0 && inTitle === tokens.length) {
      titleMatch = "all"
    }

    let score = sum / n
    if (titleMatch === "exact") {
      score += BONUS.exact
    } else if (titleMatch === "prefix") {
      score += BONUS.prefix
    } else if (titleMatch === "all") {
      score += BONUS.allInTitle
    }
    if (row.in_stock) {
      score += BONUS.inStock
    }
    if (row.featured) {
      score += BONUS.featured
    }
    score += 20 * Number(row.rank ?? 0)
    score += Math.min(Number(row.popularity ?? 0), 25) * 0.2
    return { row, score, title_match: titleMatch, coverage: covered / n }
  })
}

export function sortRanked(ranked: Ranked[], sort: Sort): Ranked[] {
  const byScore = (a: Ranked, b: Ranked) =>
    b.score - a.score || a.row.title_norm.localeCompare(b.row.title_norm)
  if (sort === "relevance") {
    return [...ranked].sort(byScore)
  }
  const stock = (r: Ranked) => (r.row.in_stock ? 1 : 0)
  const price = (r: Ranked) => (r.row.price_from === null ? Number.POSITIVE_INFINITY : Number(r.row.price_from))
  const thc = (r: Ranked) => (r.row.thc === null || r.row.thc === undefined ? -1 : Number(r.row.thc))
  const created = (r: Ranked) => (r.row.product_created_at ? new Date(r.row.product_created_at).getTime() : 0)
  const pop = (r: Ranked) => Number(r.row.popularity ?? 0)
  return [...ranked].sort((a, b) => {
    if (stock(a) !== stock(b)) {
      return stock(b) - stock(a)
    }
    switch (sort) {
      case "price_asc":
        return price(a) - price(b) || byScore(a, b)
      case "price_desc":
        return price(b) - price(a) || byScore(a, b)
      case "newest":
        return created(b) - created(a) || byScore(a, b)
      case "potency":
        return thc(b) - thc(a) || byScore(a, b)
      case "popular":
        return pop(b) - pop(a) || byScore(a, b)
      default:
        return byScore(a, b)
    }
  })
}

export function toHit(row: SearchRow): Hit {
  return {
    id: row.product_id,
    handle: row.handle,
    title: row.title,
    thumbnail: row.thumbnail ?? null,
    brand: row.brand ?? null,
    strain_type: row.strain_type ?? null,
    price_from: row.price_from === null || row.price_from === undefined ? null : Number(row.price_from),
    price_to: row.price_to == null ? null : Number(row.price_to),
    in_stock: row.in_stock === true,
  }
}

/** How alike two products are, for "something like X". Higher is closer. */
export function similarityScore(anchor: SearchRow, candidate: SearchRow): number {
  let score = 0
  const same = <T>(a: T | null | undefined, b: T | null | undefined) => a != null && a === b
  if (same(anchor.subcategory, candidate.subcategory)) score += 30
  if (same(anchor.strain_type, candidate.strain_type)) score += 25
  if (same(anchor.tier, candidate.tier)) score += 15
  if (same(anchor.product_type_slug, candidate.product_type_slug)) score += 15
  const anchorBrands: string[] = anchor.brand_slugs ?? []
  const candidateBrands: string[] = candidate.brand_slugs ?? []
  if (anchorBrands.some((b) => candidateBrands.includes(b))) score += 10
  const anchorSizes: string[] = anchor.size_keys ?? []
  const candidateSizes: string[] = candidate.size_keys ?? []
  if (anchorSizes.some((s) => candidateSizes.includes(s))) score += 5
  // shared words in the name (flavours, strain families)
  const a = new Set(tokenize(anchor.title_norm))
  const shared = tokenize(candidate.title_norm).filter((w) => a.has(w) && w.length > 2).length
  score += Math.min(shared, 3) * 8
  // price closeness, 0..10
  const pa = Number(anchor.price_from)
  const pc = Number(candidate.price_from)
  if (Number.isFinite(pa) && Number.isFinite(pc) && pa > 0) {
    score += 10 * Math.max(0, 1 - Math.abs(pa - pc) / pa)
  }
  if (candidate.in_stock) score += 40
  if (candidate.featured) score += 3
  return score
}
