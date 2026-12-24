// The instant layer's database access: builds one SQL statement for a text
// query and/or a validated filter set. Text matching per token is
// full-text (english stemming, synonym expansion) OR a word-prefix match on the
// last token OR trigram similarity (typos). Ranking happens in rank.ts.

import { type Db, pgTextArray, queryRows, type Row } from "./db"
import { contentTokens, normalizeQuery } from "./normalize"
import { SEARCH_TABLE } from "./schema-sql"
import { applyPhrases, expansionTerms } from "./synonyms"
import type { Filters, Sort } from "./types"

export type QueryToken = {
  tok: string
  /** Text-search terms: the token itself plus synonym expansions. */
  terms: string[]
  /** Match as a word prefix too (the word being typed). */
  prefix: boolean
  /** word_similarity threshold for typo matching, or null for very short words. */
  fuzzy: number | null
}

export const MAX_CANDIDATES = 200
const MAX_TOKENS = 6

function fuzzyThreshold(len: number): number | null {
  if (len < 5) {
    return null
  }
  return len >= 7 ? 0.45 : 0.5
}

export function buildQueryTokens(text: string): QueryToken[] {
  const normalized = applyPhrases(normalizeQuery(text))
  // $ and % survive normalisation for the price parser; they mean nothing to the matcher
  const tokens = contentTokens(normalized, MAX_TOKENS + 2)
    .map((t) => t.replace(/[$%]/g, ""))
    .filter(Boolean)
    .slice(0, MAX_TOKENS)
  return tokens.map((tok, i) => {
    const terms = Array.from(new Set([tok, ...expansionTerms(tok)]))
    return {
      tok,
      terms,
      prefix: i === tokens.length - 1 && tok.length >= 2,
      fuzzy: fuzzyThreshold(tok.length),
    }
  })
}

function quoteLexeme(word: string): string {
  return `'${word.replace(/[^a-z0-9./]/g, "")}'`
}

/** A tsquery string for to_tsquery('english', ...). Multi-word terms become phrases. */
export function termsToTsQuery(terms: string[]): string {
  const parts: string[] = []
  for (const term of terms) {
    const words = term
      .toLowerCase()
      .split(/[^a-z0-9./]+/)
      .map((w) => w.replace(/[^a-z0-9./]/g, ""))
      .filter(Boolean)
    if (words.length === 0) {
      continue
    }
    parts.push(words.length === 1 ? quoteLexeme(words[0]) : `(${words.map(quoteLexeme).join(" <-> ")})`)
  }
  return parts.join(" | ")
}

export type SearchRow = Row & {
  product_id: string
  handle: string
  title: string
  title_norm: string
  thumbnail: string | null
  brand: string | null
  brand_text: string
  meta_text: string
  strain_type: string | null
  price_from: string | number | null
  price_to: string | number | null
  in_stock: boolean
  featured: boolean
  rating: number | null
  popularity: number
  thc: string | number | null
  product_created_at: string | Date | null
  total_n: number | string
  thc_n: number | string
  /** Whether ANY row of the whole filtered set (not only this page) shows AI-suggested feelings. */
  ai_feelings_any?: boolean
  rank?: number
}

const SELECT_COLUMNS = `d.product_id, d.handle, d.title, d.title_norm, d.thumbnail, d.brand, d.brand_text, d.meta_text,
  d.feelings, d.effects_source, d.strain_type, d.subcategory, d.tier, d.product_type_slug, d.brand_slugs, d.category_handles, d.size_keys,
  facts.price_from, facts.price_to, facts.in_stock, d.featured, d.on_sale, d.rating, d.popularity, d.thc, d.product_created_at,
  count(*) over () as total_n, count(d.thc) over () as thc_n,
  coalesce(bool_or(d.effects_source = 'ai_suggested' and coalesce(cardinality(d.feelings), 0) > 0) over (), false) as ai_feelings_any`

function orderBy(sort: Sort): string {
  switch (sort) {
    case "price_asc":
      return "facts.in_stock desc, facts.price_from asc nulls last, d.title_norm asc"
    case "price_desc":
      return "facts.in_stock desc, facts.price_from desc nulls last, d.title_norm asc"
    case "newest":
      return "facts.in_stock desc, d.product_created_at desc nulls last, d.title_norm asc"
    case "potency":
      return "facts.in_stock desc, d.thc desc nulls last, d.featured desc, d.title_norm asc"
    default:
      return "facts.in_stock desc, d.popularity desc, d.featured desc, d.title_norm asc"
  }
}

type Clauses = { sql: string[]; bindings: unknown[] }

function filterClauses(filters: Partial<Filters>, salesChannelIds: string[] | undefined, excludeIds?: string[]): Clauses {
  const sql: string[] = []
  const bindings: unknown[] = []
  const arr = (column: string, values: string[] | undefined, op: "&&" | "any") => {
    if (!values || values.length === 0) {
      return
    }
    if (op === "&&") {
      sql.push(`d.${column} && ?::text[]`)
    } else {
      sql.push(`d.${column} = any(?::text[])`)
    }
    bindings.push(pgTextArray(values))
  }
  if (salesChannelIds && salesChannelIds.length > 0) {
    sql.push("d.sales_channel_ids && ?::text[]")
    bindings.push(pgTextArray(salesChannelIds))
  } else {
    sql.push("false")
  }
  arr("category_handles", filters.categories, "&&")
  arr("subcategory", filters.subcategories, "any")
  arr("strain_type", filters.strain_types, "any")
  arr("brand_slugs", filters.brands, "&&")
  arr("tier", filters.tiers, "any")
  arr("product_type_slug", filters.product_types, "any")
  arr("feelings", filters.feelings, "&&")
  if (excludeIds && excludeIds.length > 0) {
    sql.push("d.product_id <> all(?::text[])")
    bindings.push(pgTextArray(excludeIds))
  }
  return { sql, bindings }
}

/** Filter one variant before aggregating its price and channel availability. */
function variantSource(filters: Partial<Filters>, salesChannelIds: string[] | undefined): BuiltQuery {
  const clauses: string[] = []
  const channels = pgTextArray(salesChannelIds ?? [])
  const bindings: unknown[] = [channels]
  if (filters.sizes?.length) {
    clauses.push("v.size_key = any(?::text[])")
    bindings.push(pgTextArray(filters.sizes))
  }
  if (filters.price_max !== null && filters.price_max !== undefined) {
    clauses.push("v.price <= ?")
    bindings.push(filters.price_max)
  }
  if (filters.price_min !== null && filters.price_min !== undefined) {
    clauses.push("v.price >= ?")
    bindings.push(filters.price_min)
  }
  if (filters.in_stock) {
    clauses.push("v.in_stock_channel_ids && ?::text[]")
    bindings.push(channels)
  }
  return {
    sql: `"${SEARCH_TABLE}" d cross join lateral (
      select case when bool_or(v.available) then min(v.price) filter (where v.available) else min(v.price) end as price_from,
             case when bool_or(v.available) then max(v.price) filter (where v.available) else max(v.price) end as price_to,
             coalesce(bool_or(v.available), false) as in_stock,
             count(*) as variant_count
      from (
        select v.*, v.in_stock_channel_ids && ?::text[] as available
        from jsonb_to_recordset(d.variants) as v(size_key text, price numeric, in_stock_channel_ids text[])
        ${clauses.length ? `where ${clauses.join(" and ")}` : ""}
      ) v
    ) facts`,
    bindings,
  }
}

export type SearchQueryInput = {
  tokens: QueryToken[]
  filters: Partial<Filters>
  sort: Sort
  limit: number
  offset?: number
  salesChannelIds?: string[]
  excludeIds?: string[]
}

export type BuiltQuery = { sql: string; bindings: unknown[] }

/** One statement. With tokens: candidates matching any token, best full-text rank first. Without: filters + sort. */
export function buildSearchSql(input: SearchQueryInput): BuiltQuery {
  const { tokens, filters, sort, limit, offset = 0, salesChannelIds, excludeIds } = input
  const where = filterClauses(filters, salesChannelIds, excludeIds)
  const source = variantSource(filters, salesChannelIds)
  if (filters.sizes?.length || filters.in_stock || filters.price_min != null || filters.price_max != null) {
    where.sql.push("facts.variant_count > 0")
  }
  const selectBindings: unknown[] = []
  const whereBindings: unknown[] = [...where.bindings]
  const whereSql = [...where.sql]

  if (tokens.length === 0) {
    const sql = `select ${SELECT_COLUMNS}, 0::float as rank from ${source.sql}
      ${whereSql.length ? `where ${whereSql.join(" and ")}` : ""}
      order by ${orderBy(sort)}, d.product_id asc limit ?${offset ? " offset ?" : ""}`
    return { sql, bindings: [...source.bindings, ...whereBindings, limit, ...(offset ? [offset] : [])] }
  }

  const matchExprs: string[] = []
  const matchBindings: unknown[] = []
  const rankTerms: string[] = []
  const tokenSelects: string[] = []
  tokens.forEach((t, i) => {
    const ts = termsToTsQuery(t.terms)
    const parts: string[] = []
    const partBindings: unknown[] = []
    if (ts) {
      parts.push("d.tsv @@ to_tsquery('english', ?)")
      partBindings.push(ts)
      rankTerms.push(ts)
    }
    if (t.prefix) {
      parts.push("(d.name_text like ? or d.name_text like ?)")
      partBindings.push(`${t.tok}%`, `% ${t.tok}%`)
    }
    if (t.fuzzy !== null) {
      parts.push("word_similarity(?, d.name_text) >= ?")
      partBindings.push(t.tok, t.fuzzy)
    }
    if (parts.length === 0) {
      parts.push("false")
    }
    const expr = `(${parts.join(" or ")})`
    matchExprs.push(expr)
    matchBindings.push(...partBindings)
    tokenSelects.push(
      `${expr} as m${i}`,
      `word_similarity(?, d.name_text) as w${i}`,
      `word_similarity(?, d.title_norm) as t${i}`,
      `word_similarity(?, d.brand_text) as b${i}`
    )
    selectBindings.push(...partBindings, t.tok, t.tok, t.tok)
  })

  const rankExpr = rankTerms.length ? "ts_rank_cd(d.tsv, to_tsquery('english', ?), 32)" : "0::float"
  const rankBindings = rankTerms.length ? [rankTerms.join(" | ")] : []

  whereSql.push(`(${matchExprs.join(" or ")})`)
  const sql = `select ${SELECT_COLUMNS}, ${rankExpr} as rank, ${tokenSelects.join(", ")}
    from ${source.sql}
    where ${whereSql.join(" and ")}
    order by rank desc, facts.in_stock desc, d.title_norm asc, d.product_id asc limit ?`
  // bindings in textual order: select-list (rank, token selects), then where
  return {
    sql,
    bindings: [...rankBindings, ...selectBindings, ...source.bindings, ...whereBindings, ...matchBindings, limit],
  }
}

export async function runSearch(db: Db, input: SearchQueryInput): Promise<SearchRow[]> {
  const built = buildSearchSql(input)
  return (await queryRows(db, built.sql, built.bindings)) as SearchRow[]
}

/**
 * Fuzzy title lookup for type-ahead when prefix matching finds little. Applies the same
 * sales-channel scope as every other query: a typo must not surface a product the
 * publishable key cannot sell. (The table holds published products only; a product
 * unpublished since the last refresh disappears at the next one, like every search result.)
 */
export async function fuzzyTitles(db: Db, text: string, limit: number, salesChannelIds?: string[]): Promise<Row[]> {
  if (!salesChannelIds?.length) return []
  const source = variantSource({}, salesChannelIds)
  return queryRows(
    db,
    `select d.product_id, d.handle, d.title, d.thumbnail, d.brand, facts.in_stock,
            word_similarity(?, d.name_text) as sim
     from ${source.sql}
     where word_similarity(?, d.name_text) >= 0.45 and d.sales_channel_ids && ?::text[]
     order by sim desc, facts.in_stock desc, d.title_norm asc limit ?`,
    [text, ...source.bindings, text, pgTextArray(salesChannelIds), limit]
  )
}
