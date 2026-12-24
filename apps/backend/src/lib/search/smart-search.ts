import { getRateLimitStore, type RateLimitStore } from "../rate-limit/store"
// Orchestrates a search: instant layer first, smart layer only for intent.
//
//   instant  Postgres full-text + trigram over the search document table.
//   smart    rule parser (always first), then the model only when the rules
//            cannot read the query; validated against the live vocabulary.
//   auto     instant for names, smart for intent.
//
// The model is optional everywhere: AI off, rate limited, timed out, refused
// or erroring all end in the rule-based result, silently.

import { isAiEnabled, aiModel } from "../ai/client"
import { type AiOutcome, type AiParse, parseWithModel } from "./ai-parse"
import { outcomeUsage, type SearchBudget } from "./budget"
import { getSnapshot } from "./catalog"
import { type Db } from "./db"
import { buildExplanation, describePrice, describeSizes } from "./explain"
import { exactTitleKey, MAX_QUERY_CHARS, normalizeQuery, tokenize } from "./normalize"
import { getCachedParse, parseCacheKey, setCachedParse } from "./parse-cache"
import { allowModelCall, type Limits } from "./rate-limit"
import { buildQueryTokens, MAX_CANDIDATES, runSearch, type SearchRow } from "./query"
import { rankRows, similarityScore, sortRanked, toHit } from "./rank"
import { parseRules, type RuleParse } from "./rules"
import type { KeyValueStore } from "./store"
import {
  emptyFilters,
  type Filters,
  type Hit,
  type SearchMode,
  type Snapshot,
  type Sort,
  type Vocabulary,
} from "./types"
import { applyFeelingPhrases, feelingOfWord, HEALTH_INTENT } from "./synonyms"
import { mergeFilters, validateFilters } from "./validate"

export type SearchParams = {
  /** What the ordinary and instant search read; only its first MAX_QUERY_CHARS characters are used. */
  q: string
  /** The longer typed text (parseSearchQuery().typed): read ONLY by the feeling decision. Defaults to q. */
  typed?: string
  limit: number
  offset?: number
  mode: SearchMode
  ip: string
  salesChannelIds?: string[]
}

export type SearchDeps = {
  db: Db
  store: KeyValueStore
  rateLimitStore?: RateLimitStore
  limits: Limits
  /** Called after every model attempt (logging). `cost_usd` is our estimate for that call. */
  onModelCall?: (outcome: AiOutcome, cost_usd: number) => void
  /** Monthly dollar cap. Omitted = no cap (unit tests); the route always passes it. */
  budget?: SearchBudget
}

export type SearchResponse = {
  hits: Hit[]
  filters: Filters
  explanation: string | null
  mode_used: "instant" | "smart"
  took_ms: number
  /** Matches before the limit (capped at 200 for text queries). */
  total: number
  /** Who read the query: nothing (instant), the rules, the model, or a cached model parse. */
  parser: "none" | "rules" | "ai" | "ai_cache"
  /** Filters dropped so the page is not empty, e.g. ["price", "size"]. */
  relaxed: string[]
  /** Effect / health words that were not used as filters. */
  unmapped: string[]
}

export const DEFAULT_LIMIT = 24
export const MAX_LIMIT = 60

export function clampLimit(value: unknown): number {
  const n = typeof value === "string" ? Number.parseInt(value, 10) : typeof value === "number" ? value : NaN
  if (!Number.isFinite(n) || n < 1) {
    return DEFAULT_LIMIT
  }
  return Math.min(n, MAX_LIMIT)
}

const POTENCY_MIN_COVERAGE = 0.5
const POTENCY_MIN_PRODUCTS = 10

/** "Strong" may sort by THC only when most products carry real lab data. */
export function potencyAvailable(vocab: Vocabulary): boolean {
  const { with_data, total } = vocab.potency
  return total > 0 && with_data >= POTENCY_MIN_PRODUCTS && with_data / total >= POTENCY_MIN_COVERAGE
}

function now(): number {
  return Number(process.hrtime.bigint() / 1_000n) / 1000
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

// ---- instant layer -------------------------------------------------------

/** Found.aiFeelings: some row of the WHOLE result set (every page) shows AI-suggested feelings (audit 8, finding 5). */
type Found = { rows: SearchRow[]; total: number; full: number; aiFeelings: boolean }

const hasAiFeelings = (row: SearchRow) =>
  row.effects_source === "ai_suggested" && Array.isArray(row.feelings) && row.feelings.length > 0

async function instantRows(
  db: Db,
  text: string,
  filters: Partial<Filters>,
  sort: Sort,
  limit: number,
  salesChannelIds?: string[],
  offset = 0
): Promise<Found> {
  const tokens = buildQueryTokens(text)
  if (tokens.length === 0) {
    const rows = await runSearch(db, { tokens: [], filters, sort, limit, offset, salesChannelIds })
    // A page beyond the last row is not an empty search. Keep its total and filters,
    // including after products leave the catalog between requests.
    const countRows = rows.length || !offset ? rows : await runSearch(db, { tokens: [], filters, sort, limit: 1, salesChannelIds })
    const total = countRows.length ? Number(countRows[0].total_n) : 0
    // The window aggregate covers every filtered row, so every page of one search answers the same, at no extra query.
    const aiFeelings = countRows[0]?.ai_feelings_any === true || rows.some(hasAiFeelings)
    return { rows, total, full: total, aiFeelings }
  }
  const candidates = await runSearch(db, { tokens, filters, sort: "relevance", limit: MAX_CANDIDATES, salesChannelIds })
  const ranked = sortRanked(rankRows(candidates, tokens, normalizeQuery(text)), sort)
  return {
    rows: ranked.slice(offset, offset + limit).map((r) => r.row),
    total: ranked.length,
    // how many results contain every word of the text
    full: ranked.filter((r) => r.coverage === 1).length,
    // over the whole ranked candidate set (the same set `total` counts), not this page
    aiFeelings: ranked.some((r) => hasAiFeelings(r.row)),
  }
}

/**
 * The products a name refers to, only when they match a title (not a loose hit).
 * Several products can share a name (same strain as flower and as a pre-roll),
 * so all products with the best title come back, best first.
 */
export async function resolveProducts(db: Db, name: string, salesChannelIds?: string[]): Promise<SearchRow[]> {
  const tokens = buildQueryTokens(name)
  if (tokens.length === 0) {
    return []
  }
  const candidates = await runSearch(db, { tokens, filters: {}, sort: "relevance", limit: 30, salesChannelIds })
  const ranked = sortRanked(rankRows(candidates, tokens, normalizeQuery(name)), "relevance")
  const best = ranked.find((r) => r.title_match !== null && r.coverage === 1)
  if (!best) {
    return []
  }
  return ranked
    .filter((r) => r.row.title_norm === best.row.title_norm && r.coverage === 1)
    .slice(0, 5)
    .map((r) => r.row)
}

// ---- smart layer ---------------------------------------------------------

type Plan = {
  filters: Filters
  parser: SearchResponse["parser"]
  potency_requested: boolean
  unmapped: string[]
  similar_name: string | null
  cheaper: boolean
  sort_candidates: Sort[]
}

function ruleFilters(rules: RuleParse, vocab: Vocabulary): Filters {
  return validateFilters(rules.filters, vocab).filters
}

async function modelParse(
  deps: SearchDeps,
  params: SearchParams,
  normalized: string,
  vocab: Vocabulary
): Promise<{ parse: AiParse; cached: boolean } | null> {
  if (!isAiEnabled()) {
    return null
  }
  const key = parseCacheKey(normalized, vocab.version, aiModel("search"))
  const cached = await getCachedParse(deps.store, key)
  if (cached) {
    return { parse: cached, cached: true }
  }
  // A month's spend at the cap stops model parsing; the rule parser answers, silently.
  // (Checked before the rate limiter so a capped month does not eat per-minute tokens.)
  if (deps.budget && !(await deps.budget.hasRoom())) {
    return null
  }
  if (!(await allowModelCall(deps.rateLimitStore ?? getRateLimitStore(), params.ip, deps.limits))) {
    return null
  }
  const outcome = await parseWithModel(normalized, vocab)
  const cost = deps.budget ? await deps.budget.record(outcome.model, outcomeUsage(outcome)) : 0
  deps.onModelCall?.(outcome, cost)
  if (!outcome.ok) {
    return null
  }
  await setCachedParse(deps.store, key, outcome.parse)
  return { parse: outcome.parse, cached: false }
}

/**
 * The words the model left unmapped that may be shown back to the shopper: only
 * words the shopper typed or the catalog itself uses. Anything else the model
 * wrote is dropped, so a model answer can never put its own text in the explanation.
 */
export function usableUnmapped(modelWords: string[], normalizedQuery: string, vocab: Vocabulary): string[] {
  const typed = new Set(tokenize(normalizedQuery))
  const out: string[] = []
  for (const entry of modelWords) {
    const words = tokenize(normalizeQuery(entry))
    if (words.length > 0 && words.every((w) => typed.has(w) || vocab.words.has(w))) {
      out.push(words.join(" "))
    }
  }
  return out
}

function pickSort(candidates: Sort[], vocab: Vocabulary): { sort: Sort; potency_applied: boolean } {
  const available = potencyAvailable(vocab)
  for (const sort of candidates) {
    if (sort === "potency" && !available) {
      continue
    }
    return { sort, potency_applied: sort === "potency" }
  }
  return { sort: candidates.includes("potency") ? "popular" : (candidates[0] ?? "relevance"), potency_applied: false }
}

async function plan(
  deps: SearchDeps,
  params: SearchParams,
  normalized: string,
  rules: RuleParse,
  vocab: Vocabulary,
  useModel: boolean
): Promise<Plan> {
  let filters = ruleFilters(rules, vocab)
  let parser: SearchResponse["parser"] = rules.extracted ? "rules" : "none"
  const sortCandidates: Sort[] = [...rules.sort_candidates]
  let potencyRequested = rules.potency_intent
  let similarName = rules.similar_text
  let cheaper = rules.cheaper
  const unmapped = [...rules.unmapped]

  if (useModel) {
    const result = await modelParse(deps, params, normalized, vocab)
    if (result) {
      const ai = result.parse
      const ruleFeelings = filters.feelings
      filters = mergeFilters(filters, ai.filters)
      // Feeling interpretation belongs exclusively to the deterministic rules.
      filters.feelings = ruleFeelings
      parser = result.cached ? "ai_cache" : "ai"
      if (ai.filters.sort !== "relevance" && !sortCandidates.includes(ai.filters.sort)) {
        sortCandidates.push(ai.filters.sort)
      }
      potencyRequested = potencyRequested || ai.filters.sort === "potency"
      similarName = similarName ?? ai.similar_name
      cheaper = cheaper || ai.cheaper
      unmapped.push(...usableUnmapped(ai.unmapped, normalized, vocab))
    }
  } else if (!rules.extracted) {
    parser = "none"
  }
  return {
    filters,
    parser,
    potency_requested: potencyRequested,
    unmapped: Array.from(new Set(unmapped)),
    similar_name: similarName,
    cheaper,
    sort_candidates: sortCandidates,
  }
}

/** True when the text holds a feeling word (a synonym of a catalog feeling, "couch lock" counted as one). */
export function hasFeelingWord(text: string): boolean {
  return tokenize(applyFeelingPhrases(normalizeQuery(text))).some((word) => feelingOfWord(word) !== undefined)
}

/** Remove only synonyms of feelings actually applied, preserving unsupported phrase words. */
function withoutAppliedFeelings(text: string, feelings: string[]): string {
  if (!feelings.length) return text
  return tokenize(applyFeelingPhrases(normalizeQuery(text)))
    .filter((word) => !feelings.includes(feelingOfWord(word) ?? ""))
    .join(" ")
}

type RelaxStep = { key: string; clear: (f: Filters) => void; label: (f: Filters, vocab: Vocabulary) => string; has: (f: Filters) => boolean }

const RELAX_STEPS: RelaxStep[] = [
  { key: "feelings", has: (f) => f.feelings.length > 0, clear: (f) => void (f.feelings = []), label: (f) => `feeling: ${f.feelings.join(" or ").replace(/_/g, " ")}` },
  { key: "text", has: (f) => f.text !== "", clear: (f) => void (f.text = ""), label: (f) => `"${f.text}"` },
  { key: "sizes", has: (f) => f.sizes.length > 0, clear: (f) => void (f.sizes = []), label: (f) => describeSizes(f.sizes) },
  {
    key: "price",
    has: (f) => f.price_min !== null || f.price_max !== null,
    clear: (f) => {
      f.price_min = null
      f.price_max = null
    },
    label: (f) => describePrice(f),
  },
  {
    key: "tiers",
    has: (f) => f.tiers.length > 0,
    clear: (f) => void (f.tiers = []),
    label: (f, v) => f.tiers.map((t) => v.tiers.find((x) => x.value === t)?.label ?? t).join(" or "),
  },
  {
    key: "product_types",
    has: (f) => f.product_types.length > 0,
    clear: (f) => void (f.product_types = []),
    label: (f, v) => f.product_types.map((t) => v.product_types.find((x) => x.value === t)?.label ?? t).join(" or "),
  },
  {
    key: "brands",
    has: (f) => f.brands.length > 0,
    clear: (f) => void (f.brands = []),
    label: (f, v) => f.brands.map((b) => v.brands.find((x) => x.slug === b)?.name ?? b).join(" or "),
  },
  { key: "subcategories", has: (f) => f.subcategories.length > 0, clear: (f) => void (f.subcategories = []), label: (f) => f.subcategories.join(" or ").replace(/-/g, " ") },
  { key: "strain_types", has: (f) => f.strain_types.length > 0, clear: (f) => void (f.strain_types = []), label: (f) => f.strain_types.join(" or ") },
  { key: "in_stock", has: (f) => f.in_stock, clear: (f) => void (f.in_stock = false), label: () => "in-stock only" },
]

async function execute(
  deps: SearchDeps,
  params: SearchParams,
  filters: Filters,
  vocab: Vocabulary,
  anchors: SearchRow[]
): Promise<{ rows: SearchRow[]; total: number; aiFeelings: boolean; filters: Filters; relaxed: Array<{ key: string; label: string }> }> {
  const run = async (f: Filters): Promise<Found> => {
    if (f.similar_to && anchors.length > 0) {
      const found = await similarRows(deps.db, f, anchors, params.limit, params.salesChannelIds, params.offset)
      return { ...found, full: found.total }
    }
    return instantRows(deps.db, f.text, f, f.sort, params.limit, params.salesChannelIds, params.offset)
  }
  // Good enough = something found, and with free text, something that has all its words.
  const good = (r: Found, f: Filters) => r.total > 0 && (f.text === "" || r.full > 0)

  let current = filters
  const first = await run(current)
  const relaxed: Array<{ key: string; label: string }> = []
  if (good(first, current) || current.similar_to) {
    return { rows: first.rows, total: first.total, aiFeelings: first.aiFeelings, filters: current, relaxed }
  }

  // Drop the loosest constraints first, keeping the words the shopper typed as long as possible.
  const attempt = async (steps: RelaxStep[], start: Filters) => {
    const f = { ...start }
    const dropped: Array<{ key: string; label: string }> = []
    for (const step of steps) {
      if (!step.has(f)) continue
      dropped.push({ key: step.key, label: step.label(f, vocab) })
      step.clear(f)
      const found = await run(f)
      if (good(found, f)) {
        return { rows: found.rows, total: found.total, aiFeelings: found.aiFeelings, filters: f, relaxed: dropped }
      }
    }
    return null
  }
  const keepText = await attempt(RELAX_STEPS.filter((s) => s.key !== "text"), current)
  if (keepText) {
    return keepText
  }
  if (first.total > 0) {
    // only partial text matches exist: show them rather than dropping the words
    return { rows: first.rows, total: first.total, aiFeelings: first.aiFeelings, filters: current, relaxed }
  }
  const all = await attempt(RELAX_STEPS, current)
  return all ?? { rows: [], total: 0, aiFeelings: false, filters: current, relaxed }
}

async function similarRows(
  db: Db,
  filters: Filters,
  anchors: SearchRow[],
  limit: number,
  salesChannelIds?: string[],
  offset = 0
): Promise<{ rows: SearchRow[]; total: number; aiFeelings: boolean }> {
  const categories = filters.categories.length
    ? filters.categories
    : Array.from(new Set(anchors.flatMap((a) => (a.category_handles ?? []) as string[])))
  const rows = await runSearch(db, {
    tokens: [],
    filters: { ...filters, categories },
    sort: "relevance",
    limit: MAX_CANDIDATES,
    salesChannelIds,
    excludeIds: anchors.map((a) => a.product_id),
  })
  const scored = rows
    .map((row) => ({ row, score: Math.max(...anchors.map((a) => similarityScore(a, row))) }))
    .sort((a, b) =>
      filters.sort === "price_asc" ? Number(a.row.price_from) - Number(b.row.price_from) : b.score - a.score
    )
  return {
    rows: scored.slice(offset, offset + limit).map((s) => s.row),
    total: scored.length,
    aiFeelings: scored.some((s) => hasAiFeelings(s.row)),
  }
}

// ---- entry point ---------------------------------------------------------

const visibleVocabCache = new WeakMap<Snapshot, Map<string, Vocabulary>>()
const MAX_CACHED_CHANNEL_SETS = 16

/**
 * The snapshot vocabulary with feelings and potency coverage scoped to visible products. Cached per
 * snapshot and channel set: the same object comes back for every search on the same snapshot, so everything
 * keyed on it (the brand and tier phrase index) is built once per snapshot, not once per request.
 */
export function visibleVocabulary(snapshot: Snapshot, channels?: string[]): Vocabulary {
  const key = channels === undefined ? "all" : JSON.stringify(Array.from(new Set(channels)).sort())
  let bySet = visibleVocabCache.get(snapshot)
  if (!bySet) {
    bySet = new Map()
    visibleVocabCache.set(snapshot, bySet)
  }
  const cached = bySet.get(key)
  if (cached) return cached
  const products = snapshot.suggest.filter((p) => channels === undefined || p.sales_channel_ids.some((id) => channels.includes(id)))
  const visible = new Set(products.flatMap((p) => p.feelings ?? []))
  const vocab: Vocabulary = {
    ...snapshot.vocab,
    feelings: snapshot.vocab.feelings.filter((f) => visible.has(f.value)),
    potency: channels === undefined ? snapshot.vocab.potency : {
      with_data: products.filter((p) => p.has_thc === true).length,
      total: products.length,
    },
  }
  if (bySet.size >= MAX_CACHED_CHANNEL_SETS) bySet.clear()
  bySet.set(key, vocab)
  return vocab
}

/**
 * True when the query is exactly the title of a product the requested channels can see AND any filter the rules read
 * from it would hide that product: a category, brand, subcategory, strain type, tier, product line or size it does not
 * carry (the same "does not carry" test the SQL filter applies). A name whose filter words agree with the product
 * ("Plain Value Flower" is flower) keeps the ordinary smart answer.
 */
/**
 * How the exact-name rescue treats each filter key (every key of Filters, which covers every key parseRules returns;
 * the type makes a new key a compile error and the unit test "no filter key goes unjudged" makes it a test failure).
 * - judged: compared with the snapshot fact the SQL filter reads (the SQL keeps a product only if it carries one of
 *   the wanted values).
 * - assumed_hiding: the snapshot has no per-size price or per-size stock, and the SQL requires size, price and stock to
 *   match the SAME variant, so any set price or in-stock filter is treated as possibly hiding the named product.
 * - never_hides: does not drop a product (sort only orders; text holds words of the query, which the title carries;
 *   similar_to is never set by the rules parser).
 */
export const EXACT_NAME_FILTER_TREATMENT = {
  categories: "judged",
  brands: "judged",
  subcategories: "judged",
  strain_types: "judged",
  tiers: "judged",
  product_types: "judged",
  sizes: "judged",
  feelings: "judged",
  price_min: "assumed_hiding",
  price_max: "assumed_hiding",
  in_stock: "assumed_hiding",
  sort: "never_hides",
  text: "never_hides",
  similar_to: "never_hides",
} as const satisfies Record<keyof Filters, "judged" | "assumed_hiding" | "never_hides">

type JudgedKey = { [K in keyof typeof EXACT_NAME_FILTER_TREATMENT]: (typeof EXACT_NAME_FILTER_TREATMENT)[K] extends "judged" ? K : never }[keyof typeof EXACT_NAME_FILTER_TREATMENT]

/** The snapshot fact each judged filter is compared with. */
const JUDGED_FACTS: Record<JudgedKey, (p: Snapshot["suggest"][number]) => Array<string | null | undefined>> = {
  categories: (p) => p.category_handles ?? [],
  brands: (p) => p.brand_slugs ?? [],
  subcategories: (p) => [p.subcategory],
  strain_types: (p) => [p.strain_type],
  tiers: (p) => [p.tier],
  product_types: (p) => [p.product_type_slug],
  sizes: (p) => p.size_keys ?? [],
  feelings: (p) => p.feelings ?? [],
}

export function filtersHideNamedProduct(
  snapshot: Snapshot,
  query: string,
  filters: Partial<Record<keyof Filters, unknown>>,
  channels?: string[]
): boolean {
  // One normalisation for both sides (exactTitleKey), never normalizeQuery on one and foldField on the other.
  const key = exactTitleKey(query)
  if (!key) return false
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [])
  const checks = (Object.keys(JUDGED_FACTS) as JudgedKey[]).map((k) => [new Set(list(filters[k])), JUDGED_FACTS[k]] as const)
  const assumedHiding =
    filters.price_min != null || filters.price_max != null || filters.in_stock === true
  return snapshot.suggest.some(
    (p) =>
      (channels === undefined || p.sales_channel_ids.some((id) => channels.includes(id))) &&
      exactTitleKey(p.title) === key &&
      (assumedHiding || checks.some(([want, has]) => want.size > 0 && !has(p).some((v) => typeof v === "string" && want.has(v))))
  )
}

export async function smartSearch(deps: SearchDeps, params: SearchParams): Promise<SearchResponse> {
  const started = now()
  const snapshot = await getSnapshot(deps.db)
  const vocab = visibleVocabulary(snapshot, params.salesChannelIds)
  // The ordinary and instant search read exactly the first MAX_QUERY_CHARS typed characters (as the route always cut).
  const normalized = normalizeQuery(params.q.slice(0, MAX_QUERY_CHARS))
  const limit = params.limit

  const finish = (partial: Omit<SearchResponse, "took_ms">): SearchResponse => ({
    ...partial,
    took_ms: round1(now() - started),
  })

  const instant = async (): Promise<SearchResponse> => {
    const { rows, total } = await instantRows(deps.db, normalized, {}, "relevance", limit, params.salesChannelIds, params.offset)
    return finish({
      hits: rows.map(toHit),
      filters: { ...emptyFilters(), text: normalized },
      explanation: null,
      mode_used: "instant",
      total,
      parser: "none",
      relaxed: [],
      unmapped: [],
    })
  }

  if (params.mode === "instant" || normalized === "") {
    return instant()
  }

  const rules = parseRules(params.typed ?? params.q, vocab)
  const wordCount = normalized.split(" ").length
  // A product's own name is a name search even when one of its words is also a filter word ("Candy Confessions" is
  // flower; "candy" alone means edibles). When those filters would hide the very product asked for, the query goes
  // to the instant layer, which ranks the exact title first. Read from the in-memory snapshot: no database round trip.
  if (rules.extracted && filtersHideNamedProduct(snapshot, params.q, rules.filters, params.salesChannelIds)) {
    return instant()
  }
  const looksLikeIntent = rules.extracted || rules.needs_model || rules.unmapped.length > 0
  if (params.mode === "auto" && !looksLikeIntent) {
    return instant()
  }
  // "smart" is an explicit opt-in: ask the model about any words the catalog does not know.
  const wantsModel =
    rules.needs_model ||
    (params.mode === "smart" && (rules.unknown_words.length > 0 || (!rules.extracted && wordCount >= 2)))
  const p = await plan(deps, params, normalized, rules, vocab, wantsModel)

  // Nothing structured came out of either parser: this is a name search.
  const hasStructure =
    p.parser !== "none" || p.filters.text !== "" || p.similar_name !== null || p.unmapped.length > 0
  if (!hasStructure) {
    return instant()
  }

  const filters: Filters = { ...p.filters }
  let similarTitle: string | null = null
  let anchors: SearchRow[] = []

  // "something like X": resolve X to a real product, or fall back to searching its words.
  if (p.similar_name) {
    anchors = await resolveProducts(deps.db, p.similar_name, params.salesChannelIds)
    if (anchors.length > 0) {
      const anchor = anchors[0]
      filters.similar_to = { id: anchor.product_id, handle: anchor.handle, title: anchor.title }
      similarTitle = anchor.title
      filters.text = ""
      const prices = anchors.map((a) => Number(a.price_from)).filter((n) => Number.isFinite(n))
      if (p.cheaper && filters.price_max === null && prices.length > 0) {
        // cheaper than the lowest-priced product with that name
        filters.price_max = Math.max(0, Math.round((Math.min(...prices) - 0.01) * 100) / 100)
      }
    } else {
      // Only the shopper's deterministic similar phrase may introduce feelings.
      // Preserve the full query's health context even when it lives outside that phrase.
      const innerVocab = rules.similar_text && !rules.feelings_blocked && !HEALTH_INTENT.test(normalized)
        ? vocab
        : { ...vocab, feelings: [] }
      const innerRules = parseRules(p.similar_name, innerVocab)
      const inner = validateFilters(innerRules.filters, innerVocab).filters
      Object.assign(filters, mergeFilters(filters, inner))
      if (!filters.text) filters.text = inner.text || p.similar_name
      // Only the note, and only for a feeling word inside the phrase: a blocked feeling is named, the search itself
      // is unchanged. A phrase with no feeling word ("like sleep") is dropped silently, as main does.
      if (rules.feelings_blocked && hasFeelingWord(p.similar_name)) p.unmapped.push(...innerRules.unmapped)
    }
  }
  // A nested "like" fallback must not lose the original query's health context.
  if (rules.feelings_blocked || HEALTH_INTENT.test(normalized)) filters.feelings = []
  if (p.cheaper && !filters.similar_to && filters.sort === "relevance") {
    p.sort_candidates.push("price_asc")
  }

  const picked = pickSort(p.sort_candidates, vocab)
  filters.sort = picked.sort
  // Never apply a real potency sort without the data.
  if (filters.sort === "potency" && !potencyAvailable(vocab)) {
    filters.sort = "popular"
  }

  // The ordinary search is final. Only an applied feeling changes the text: its own word leaves it.
  filters.text = withoutAppliedFeelings(filters.text, filters.feelings)
  const executed = await execute(deps, params, filters, vocab, anchors)
  p.unmapped = Array.from(new Set(p.unmapped
    .map((entry) => withoutAppliedFeelings(entry, executed.filters.feelings))
    .filter(Boolean)))
  const explanation = buildExplanation({
    filters: executed.filters,
    vocab,
    potency_requested: p.potency_requested,
    potency_applied: picked.potency_applied,
    unmapped: p.unmapped,
    similar_title: similarTitle,
    cheaper: p.cheaper && similarTitle !== null,
    relaxed: executed.relaxed,
    query_too_long: rules.query_too_long,
    feeling_word: hasFeelingWord(params.typed ?? params.q),
    // The note belongs to an applied feeling only: an ordinary query over an AI-suggested row says what main says.
    // It is judged over the whole result set (every page), so all pages of one search carry the same note.
    ai_suggested_feelings: executed.filters.feelings.length > 0 && executed.aiFeelings,
  })

  return finish({
    hits: executed.rows.map(toHit),
    filters: executed.filters,
    explanation,
    mode_used: "smart",
    total: executed.total,
    parser: p.parser === "none" ? "rules" : p.parser,
    relaxed: executed.relaxed.map((r) => r.key),
    unmapped: p.unmapped,
  })
}
