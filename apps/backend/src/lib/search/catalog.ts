// The in-memory catalog snapshot: vocabulary (the value sets filters may use)
// and the type-ahead list. The search table itself refreshes lazily (stale
// while revalidate, so a request never waits for a refresh once the first one
// has run). The snapshot is rebuilt when the TABLE changed (a fingerprint of the
// row hashes, not "this process wrote rows", so every PM2 process converges within
// the TTL no matter which one did the write) and at least once an hour, so the
// model's vocabulary follows the live catalog.

import { catalogFeelings } from "./feelings"
import { createHash } from "crypto"
import { type Db, queryRows, type Row } from "./db"
import { ensureSearchSchema, refreshSearchIndex, tierLabel } from "./index-build"
import { slugToLabel, tokenize } from "./normalize"
import { SEARCH_TABLE } from "./schema-sql"
import { sizeInfo } from "./sizes"
import type { Snapshot, SuggestEntry, Vocabulary } from "./types"

const DEFAULT_INDEX_TTL_MS = 60_000
export const VOCAB_MAX_AGE_MS = 60 * 60 * 1000

function indexTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const sec = Number.parseInt(env.SMART_SEARCH_INDEX_TTL_SEC ?? "", 10)
  return Number.isFinite(sec) && sec >= 5 ? sec * 1000 : DEFAULT_INDEX_TTL_MS
}

const SNAPSHOT_SQL = `
select product_id, handle, title, title_norm, thumbnail, brand, brand_slugs, brand_names, brand_text,
       category_handles, category_names, subcategory, tier, strain_type, product_type, product_type_slug,
       size_keys, sales_channel_ids, price_from, in_stock, in_stock_sales_channel_ids, thc, feelings
from "${SEARCH_TABLE}"`

// What the table holds right now: row count plus a hash of every row hash. Cheap for a
// catalog of this size and identical in every process that reads the same rows.
const FINGERPRINT_SQL = `
select count(*)::int as n, md5(coalesce(string_agg(doc_hash, '' order by product_id), '')) as h
from "${SEARCH_TABLE}"`

async function tableFingerprint(db: Db): Promise<string> {
  const rows = await queryRows(db, FINGERPRINT_SQL)
  return `${rows[0]?.n ?? 0}:${rows[0]?.h ?? ""}`
}

function bump<K>(map: Map<K, number>, key: K): void {
  map.set(key, (map.get(key) ?? 0) + 1)
}

function sortedByCount<T extends { count: number }>(items: T[], tie: (item: T) => string): T[] {
  return items.sort((a, b) => b.count - a.count || tie(a).localeCompare(tie(b)))
}

export function buildSnapshot(rows: Row[], now: number = Date.now()): Snapshot {
  const categories = new Map<string, { name: string; count: number }>()
  const subcategories = new Map<string, number>()
  const strains = new Map<string, number>()
  const brands = new Map<string, { name: string; count: number }>()
  const tiers = new Map<string, number>()
  const productTypes = new Map<string, { label: string; count: number }>()
  const sizes = new Map<string, number>()
  const feelings = new Map<string, number>()
  const words = new Set<string>()
  let priceMin: number | null = null
  let priceMax: number | null = null
  let withThc = 0

  const addWords = (text: string | null | undefined) => {
    for (const w of tokenize(text ?? "")) {
      if (w.length >= 2) {
        words.add(w)
      }
    }
  }

  const suggest: SuggestEntry[] = []
  for (const row of rows) {
    const handles: string[] = row.category_handles ?? []
    const names: string[] = row.category_names ?? []
    handles.forEach((handle, i) => {
      const entry = categories.get(handle) ?? { name: names[i] ?? slugToLabel(handle), count: 0 }
      entry.count += 1
      categories.set(handle, entry)
      addWords(handle.replace(/-/g, " "))
    })
    if (row.subcategory) {
      bump(subcategories, row.subcategory as string)
      addWords((row.subcategory as string).replace(/-/g, " "))
    }
    if (row.strain_type) {
      bump(strains, row.strain_type as string)
    }
    const slugs: string[] = row.brand_slugs ?? []
    const brandNames: string[] = row.brand_names ?? []
    slugs.forEach((slug, i) => {
      const entry = brands.get(slug) ?? { name: brandNames[i] ?? slugToLabel(slug), count: 0 }
      entry.count += 1
      brands.set(slug, entry)
    })
    if (row.tier) {
      bump(tiers, row.tier as string)
    }
    if (row.product_type_slug) {
      const entry = productTypes.get(row.product_type_slug) ?? { label: row.product_type as string, count: 0 }
      entry.count += 1
      productTypes.set(row.product_type_slug as string, entry)
      addWords(row.product_type_slug.replace(/-/g, " "))
    }
    for (const key of (row.size_keys ?? []) as string[]) {
      bump(sizes, key)
    }
    catalogFeelings(row.feelings).forEach((term) => bump(feelings, term))
    const price = row.price_from === null || row.price_from === undefined ? null : Number(row.price_from)
    if (price !== null && Number.isFinite(price)) {
      priceMin = priceMin === null ? price : Math.min(priceMin, price)
      priceMax = priceMax === null ? price : Math.max(priceMax, price)
    }
    if (row.thc !== null && row.thc !== undefined) {
      withThc += 1
    }
    addWords(row.title_norm)
    addWords(row.brand_text)
    suggest.push({
      id: row.product_id,
      handle: row.handle,
      title: row.title,
      title_norm: row.title_norm,
      thumbnail: row.thumbnail ?? null,
      brand: row.brand ?? null,
      in_stock: row.in_stock === true,
      in_stock_sales_channel_ids: row.in_stock_sales_channel_ids ?? [],
      sales_channel_ids: row.sales_channel_ids ?? [],
      brand_slugs: slugs,
      category_handles: handles,
      subcategory: row.subcategory ?? null,
      strain_type: row.strain_type ?? null,
      tier: row.tier ?? null,
      product_type_slug: row.product_type_slug ?? null,
      size_keys: (row.size_keys ?? []) as string[],
      feelings: catalogFeelings(row.feelings),
      has_thc: row.thc !== null && row.thc !== undefined,
    })
  }

  const vocab: Vocabulary = {
    version: "",
    loaded_at: now,
    categories: sortedByCount(
      Array.from(categories, ([handle, v]) => ({ handle, name: v.name, count: v.count })),
      (c) => c.handle
    ),
    subcategories: sortedByCount(
      Array.from(subcategories, ([value, count]) => ({ value, label: slugToLabel(value), count })),
      (c) => c.value
    ),
    strain_types: sortedByCount(
      Array.from(strains, ([value, count]) => ({ value, count })),
      (c) => c.value
    ),
    brands: sortedByCount(
      Array.from(brands, ([slug, v]) => ({ slug, name: v.name, count: v.count })),
      (c) => c.slug
    ),
    tiers: sortedByCount(
      Array.from(tiers, ([value, count]) => ({ value, label: tierLabel(value), count })),
      (c) => c.value
    ),
    product_types: sortedByCount(
      Array.from(productTypes, ([value, v]) => ({ value, label: v.label, count: v.count })),
      (c) => c.value
    ),
    sizes: Array.from(sizes, ([key, count]) => ({ key, label: sizeInfo(key).label, count })).sort(
      (a, b) => Number.parseFloat(a.key) - Number.parseFloat(b.key)
    ),
    feelings: sortedByCount(Array.from(feelings, ([value, count]) => ({ value, count })), (f) => f.value),
    price: { min: priceMin, max: priceMax },
    potency: { with_data: withThc, total: rows.length },
    words,
  }
  // The version covers the value sets only, so counts and stock never churn it.
  vocab.version = createHash("sha1")
    .update(
      JSON.stringify([
        vocab.categories.map((c) => c.handle).sort(),
        vocab.subcategories.map((c) => c.value).sort(),
        vocab.strain_types.map((c) => c.value).sort(),
        vocab.brands.map((c) => c.slug).sort(),
        vocab.tiers.map((c) => c.value).sort(),
        vocab.product_types.map((c) => c.value).sort(),
        vocab.sizes.map((c) => c.key).sort(),
        vocab.feelings.map((c) => c.value).sort(),
      ])
    )
    .digest("hex")
    .slice(0, 12)
  return { vocab, suggest, built_at: now }
}

type State = {
  snapshot: Snapshot | null
  indexedAt: number
  /** Table fingerprint the current snapshot was built from. */
  fingerprint: string | null
  inflight: Promise<Snapshot> | null
}

const state: State = { snapshot: null, indexedAt: 0, fingerprint: null, inflight: null }

export function resetCatalogForTesting(): void {
  state.snapshot = null
  state.indexedAt = 0
  state.fingerprint = null
  state.inflight = null
}

/** Replace the snapshot directly (tests and the benchmark script). */
export function setSnapshotForTesting(snapshot: Snapshot | null): void {
  state.snapshot = snapshot
  state.indexedAt = snapshot ? Date.now() : 0
  state.fingerprint = null
}

async function refresh(db: Db, now: number): Promise<Snapshot> {
  await ensureSearchSchema(db)
  await refreshSearchIndex(db)
  // Decide from the table, not from whether this process wrote rows: another process may have
  // written them (changed = 0 here) and this process's vocabulary and type-ahead list are then stale.
  // Read BEFORE the snapshot query, so a write in between is picked up by the next refresh.
  const fingerprint = await tableFingerprint(db)
  const age = state.snapshot ? now - state.snapshot.built_at : Infinity
  if (!state.snapshot || fingerprint !== state.fingerprint || age > VOCAB_MAX_AGE_MS) {
    const rows = await queryRows(db, SNAPSHOT_SQL)
    state.snapshot = buildSnapshot(rows, now)
    state.fingerprint = fingerprint
  }
  state.indexedAt = now
  return state.snapshot
}

function trackRefresh(work: Promise<Snapshot>): Promise<Snapshot> {
  const pending = work.finally(() => {
    // An older refresh must not clear a forced refresh queued behind it.
    if (state.inflight === pending) state.inflight = null
  })
  state.inflight = pending
  return pending
}

/**
 * The current snapshot. The first call waits for the first build; later calls
 * return immediately and refresh in the background once the data is stale.
 */
export async function getSnapshot(db: Db, now: number = Date.now()): Promise<Snapshot> {
  if (!state.snapshot) {
    state.inflight ??= trackRefresh(refresh(db, now))
    return state.inflight
  }
  if (now - state.indexedAt > indexTtlMs() && !state.inflight) {
    trackRefresh(
      refresh(db, now).catch((error) => {
        console.warn(`[smart-search] index refresh failed: ${error instanceof Error ? error.message : String(error)}`)
        // retry after a while rather than on every request
        state.indexedAt = now
        return state.snapshot as Snapshot
      })
    )
  }
  return state.snapshot
}

/** Force a refresh now (a subscriber or job can call this on stock/price events). */
export async function refreshCatalogNow(db: Db): Promise<void> {
  const previous = state.inflight
  await trackRefresh(
    (async () => {
      if (previous) await previous.catch(() => undefined)
      return refresh(db, Date.now())
    })()
  )
}

/**
 * Builds the index and snapshot now, without waiting for a search. Called at boot
 * (src/loaders/warm-search.ts) so the first shopper after a restart does not pay for
 * the first build. Never throws.
 */
export async function warmCatalog(db: Db): Promise<boolean> {
  try {
    await refreshCatalogNow(db)
    return true
  } catch (error) {
    console.warn(`[smart-search] warm-up failed: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}
