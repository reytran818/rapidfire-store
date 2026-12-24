// Type-ahead: product, brand and category suggestions. Served from the
// in-memory catalog snapshot (no database round trip), with one trigram query
// only when prefix matching finds almost nothing (a typo).

import { getSnapshot } from "./catalog"
import { type Db } from "./db"
import { foldField, tokenize } from "./normalize"
import { fuzzyTitles } from "./query"
import { lookupCatalogWord } from "./synonyms"

export type SuggestResponse = {
  products: Array<{ id: string; handle: string; title: string; thumbnail: string | null; brand: string | null }>
  brands: Array<{ slug: string; name: string }>
  categories: Array<{ handle: string; name: string }>
  took_ms: number
}

const MAX_PRODUCTS = 6
const MAX_BRANDS = 3
const MAX_CATEGORIES = 3
const FUZZY_BELOW = 3

function now(): number {
  return Number(process.hrtime.bigint() / 1_000n) / 1000
}

/** Every query token is the start of some word in `words`. */
function allPrefixes(tokens: string[], words: string[]): boolean {
  return tokens.every((t) => words.some((w) => w.startsWith(t)))
}

export async function suggest(
  deps: { db: Db },
  q: string,
  salesChannelIds?: string[]
): Promise<SuggestResponse> {
  if (salesChannelIds && salesChannelIds.length === 0) {
    return { products: [], brands: [], categories: [], took_ms: 0 }
  }
  const started = now()
  if (!salesChannelIds?.length) return { products: [], brands: [], categories: [], took_ms: 0 }
  const snapshot = await getSnapshot(deps.db)
  const folded = foldField(q).slice(0, 80)
  const tokens = tokenize(folded)
  if (tokens.length === 0) {
    return { products: [], brands: [], categories: [], took_ms: 0 }
  }

  const scored: Array<{ score: number; entry: (typeof snapshot.suggest)[number] }> = []
  const visibleProducts = snapshot.suggest.filter((entry) => entry.sales_channel_ids.some((id) => salesChannelIds.includes(id)))
  for (const entry of visibleProducts) {
    const titleWords = tokenize(entry.title_norm)
    const words = entry.brand ? [...titleWords, ...tokenize(foldField(entry.brand))] : titleWords
    if (!allPrefixes(tokens, words)) {
      continue
    }
    let score = 1
    if (entry.title_norm.startsWith(folded)) score = 4
    else if (allPrefixes(tokens, titleWords)) score = 3
    const inStock = salesChannelIds === undefined
      ? entry.in_stock
      : (entry.in_stock_sales_channel_ids ?? []).some((id) => salesChannelIds.includes(id))
    if (inStock) score += 0.5
    scored.push({ score, entry })
  }
  scored.sort((a, b) => b.score - a.score || a.entry.title_norm.localeCompare(b.entry.title_norm))
  const products = scored.slice(0, MAX_PRODUCTS).map((s) => ({
    id: s.entry.id,
    handle: s.entry.handle,
    title: s.entry.title,
    thumbnail: s.entry.thumbnail,
    brand: s.entry.brand,
  }))

  if (products.length < FUZZY_BELOW && folded.length >= 4) {
    const seen = new Set(products.map((p) => p.id))
    const rows = await fuzzyTitles(deps.db, folded, MAX_PRODUCTS, salesChannelIds)
    for (const row of rows) {
      if (products.length >= MAX_PRODUCTS) break
      if (seen.has(row.product_id)) continue
      products.push({
        id: row.product_id,
        handle: row.handle,
        title: row.title,
        thumbnail: row.thumbnail ?? null,
        brand: row.brand ?? null,
      })
    }
  }

  const visibleBrands = new Set(visibleProducts.flatMap((entry) => entry.brand_slugs ?? []))
  const brands = snapshot.vocab.brands
    .filter((b) => visibleBrands.has(b.slug) && allPrefixes(tokens, [...tokenize(foldField(b.name)), ...b.slug.split("-")]))
    .slice(0, MAX_BRANDS)
    .map((b) => ({ slug: b.slug, name: b.name }))

  const wordCategories = new Set<string>()
  for (const t of tokens) {
    for (const handle of lookupCatalogWord(t)?.categories ?? []) {
      wordCategories.add(handle)
    }
  }
  const visibleCategories = new Set(visibleProducts.flatMap((entry) => entry.category_handles ?? []))
  const categories = snapshot.vocab.categories
    .filter(
      (c) =>
        visibleCategories.has(c.handle) && (
          wordCategories.has(c.handle) ||
          allPrefixes(tokens, [...tokenize(foldField(c.name)), ...c.handle.split("-")])
        )
    )
    .slice(0, MAX_CATEGORIES)
    .map((c) => ({ handle: c.handle, name: c.name }))

  return { products, brands, categories, took_ms: Math.round((now() - started) * 10) / 10 }
}
