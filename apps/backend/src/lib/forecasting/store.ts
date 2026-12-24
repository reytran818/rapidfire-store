import { generateEntityId } from "@medusajs/framework/utils"
import { DEFAULT_SETTINGS, type ForecastSettings, KEEP_ITEM_RUNS, KEEP_STOCK_DAYS, HISTORY_WINDOW_DAYS } from "./config"
import { dayKey, dayKeyFromNumber, dayNumber } from "./engine"
import { applySettingsPatch, normaliseSettings, type SettingsPatch } from "./settings"
import type { ForecastItem, ForecastResult, ForecastSummary, InventoryRow, SearchDemandRow, StockObservation } from "./types"

// The only code that talks to the forecasting module's service. Everything is
// typed against a small interface so the job and the routes can be tested with
// an in-memory fake.

export const FORECASTING_MODULE_KEY = "forecasting"

// Rows come back loosely typed from the generated service methods.
type ListFn = (filters?: Record<string, unknown>, config?: Record<string, unknown>) => Promise<any[]>
type WriteFn = (data: any) => Promise<any>

export type ForecastingService = {
  listForecastSettings: ListFn
  createForecastSettings: WriteFn
  updateForecastSettings: WriteFn
  deleteForecastSettings: WriteFn
  /** Transactional, lock-serialised replace of the settings row (see modules/forecasting/service.ts). */
  replaceForecastSetting: (scope: string, build: (current: any | null) => unknown, updatedBy: string | null) => Promise<unknown>
  listForecastRuns: ListFn
  createForecastRuns: WriteFn
  listForecastItemRows: ListFn
  createForecastItemRows: WriteFn
  deleteForecastItemRows: WriteFn
  listForecastStockDays: ListFn
  createForecastStockDays: WriteFn
  updateForecastStockDays: WriteFn
  deleteForecastStockDays: WriteFn
  listForecastBriefs: ListFn
  createForecastBriefs: WriteFn
  updateForecastBriefs: WriteFn
  deleteForecastBriefs: WriteFn
  /** Transactional, lock-serialised replace of a week's brief row. */
  replaceForecastBrief: (weekKey: string, build: (current: any | null) => Record<string, unknown>) => Promise<unknown>
  listSearchDemands: ListFn
  createSearchDemands: WriteFn
  updateSearchDemands: WriteFn
}

type Scope = { resolve<T = unknown>(key: string): T }

export function forecastingService(scope: Scope): ForecastingService {
  return scope.resolve<ForecastingService>(FORECASTING_MODULE_KEY)
}

const CHUNK = 500

function chunks<T>(rows: T[], size = CHUNK): T[][] {
  const out: T[][] = []
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size))
  return out
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const GLOBAL_SCOPE = "global"

export async function loadSettings(service: ForecastingService): Promise<ForecastSettings> {
  const [row] = await service.listForecastSettings({ scope: GLOBAL_SCOPE }, { take: 1 })
  return row ? normaliseSettings(row.data) : { ...DEFAULT_SETTINGS, brands: {} }
}

export async function saveSettings(
  service: ForecastingService,
  patch: SettingsPatch,
  actorId: string | null
): Promise<ForecastSettings> {
  // Replace the row rather than update it (an update deep-merges JSON columns,
  // so a removed brand would survive). The replace is one transaction under a
  // lock, and the patch is applied to the row as it is INSIDE that lock, so two
  // saves cannot lose each other's change and a reader never sees no row.
  return (await service.replaceForecastSetting(
    GLOBAL_SCOPE,
    (row) => applySettingsPatch(row ? normaliseSettings(row.data) : { ...DEFAULT_SETTINGS, brands: {} }, patch),
    actorId
  )) as ForecastSettings
}

// ---------------------------------------------------------------------------
// Stock history
// ---------------------------------------------------------------------------

/**
 * Records today's stock per inventory item (one row per item per day; a
 * second run on the same day overwrites it). Returns how many rows changed.
 */
export async function recordStockDay(
  service: ForecastingService,
  inventory: InventoryRow[],
  locationId: string | null,
  now: number
): Promise<number> {
  const day = dayKey(now)
  const existing = new Map<string, { id: string; stocked: number; reserved: number; available: number }>()
  for (const row of await service.listForecastStockDays({ day }, { take: null, select: ["id", "inventory_item_id", "stocked", "reserved", "available"] })) {
    existing.set(row.inventory_item_id, row)
  }
  const creates: Record<string, unknown>[] = []
  const updates: Record<string, unknown>[] = []
  for (const item of inventory) {
    const levels = (item.location_levels ?? []).filter((l) => locationId === null || l.location_id === locationId)
    const stocked = levels.reduce((a, l) => a + Number(l.stocked_quantity ?? 0), 0)
    const reserved = levels.reduce((a, l) => a + Number(l.reserved_quantity ?? 0), 0)
    const available = stocked - reserved
    const prev = existing.get(item.id)
    if (!prev) creates.push({ inventory_item_id: item.id, day, stocked, reserved, available })
    else if (prev.stocked !== stocked || prev.reserved !== reserved || prev.available !== available) {
      updates.push({ id: prev.id, stocked, reserved, available })
    }
  }
  for (const part of chunks(creates)) await service.createForecastStockDays(part)
  for (const part of chunks(updates)) await service.updateForecastStockDays(part)

  // Retention: drop observations older than KEEP_STOCK_DAYS.
  const oldest = dayKeyFromNumber(dayNumber(day) - KEEP_STOCK_DAYS)
  const stale = await service.listForecastStockDays({ day: { $lt: oldest } }, { take: 5000, select: ["id"] })
  if (stale.length) await service.deleteForecastStockDays(stale.map((r) => r.id))
  return creates.length + updates.length
}

export async function loadStockHistory(service: ForecastingService, now: number): Promise<StockObservation[]> {
  const from = dayKeyFromNumber(dayNumber(dayKey(now)) - HISTORY_WINDOW_DAYS - 1)
  const rows = await service.listForecastStockDays(
    { day: { $gte: from } },
    { take: null, select: ["inventory_item_id", "day", "available"] }
  )
  return rows.map((r) => ({ inventory_item_id: r.inventory_item_id, day: r.day, available: Number(r.available) }))
}

export async function loadSearchDemand(service: ForecastingService, now: number): Promise<SearchDemandRow[]> {
  const from = dayKeyFromNumber(dayNumber(dayKey(now)) - 31)
  const rows = await service.listSearchDemands({ day: { $gte: from } }, { take: 5000 })
  return rows.map((r) => ({
    query: r.query,
    day: r.day,
    searches: Number(r.searches ?? 0),
    zero_result: Number(r.zero_result ?? 0),
    low_result: Number(r.low_result ?? 0),
    sources: Array.isArray(r.source_hashes) ? (r.source_hashes as string[]) : [],
  }))
}

// ---------------------------------------------------------------------------
// Runs and items
// ---------------------------------------------------------------------------

export type RunRow = {
  id: string
  built_at: string | Date
  trigger: string
  item_count: number
  duration_ms: number
  summary: ForecastSummary
  settings: ForecastSettings
}

/**
 * Stores one run with its items, then keeps item rows only for the last
 * KEEP_ITEM_RUNS runs.
 *
 * The run row is written LAST (its id is generated up front and the items
 * reference it), so `latestRun` can never return a run whose items are not
 * all written: a build that dies half-way leaves only orphan item rows, which
 * are cleaned up here on failure and by the next build's prune.
 */
export async function saveRun(
  service: ForecastingService,
  result: ForecastResult,
  meta: { trigger: string; duration_ms: number; settings: ForecastSettings; now: number }
): Promise<RunRow> {
  const runId = generateEntityId(undefined, "fcrun")
  const rows = result.items.map((item) => ({
    run_id: runId,
    inventory_item_id: item.inventory_item_id,
    product_id: item.product_id,
    brand_slug: item.brand_slug,
    category_id: item.category_id,
    needs_reorder: item.needs_reorder,
    confidence: item.confidence,
    suggested_qty: item.suggested_qty,
    days_of_cover: item.days_of_cover,
    flags: item.flags,
    data: item,
  }))
  let run: RunRow
  try {
    for (const part of chunks(rows)) await service.createForecastItemRows(part)
    run = (await service.createForecastRuns({
      id: runId,
      built_at: new Date(meta.now),
      trigger: meta.trigger,
      item_count: result.items.length,
      duration_ms: Math.round(meta.duration_ms),
      summary: result.summary,
      settings: meta.settings,
    })) as RunRow
  } catch (error) {
    await discardItemRows(service, [runId])
    throw error
  }

  // Keep item rows of the newest runs only; this also removes orphans of
  // builds that died before writing their run row.
  const runs = await service.listForecastRuns({}, { take: 50, order: { built_at: "DESC" }, select: ["id"] })
  const keep = runs.slice(0, KEEP_ITEM_RUNS).map((r) => r.id as string)
  if (!keep.includes(run.id)) keep.push(run.id)
  const stale = await service.listForecastItemRows({ run_id: { $nin: keep } }, { take: null, select: ["id"] })
  for (const part of chunks(stale.map((r) => r.id as string))) await service.deleteForecastItemRows(part)
  return run
}

async function discardItemRows(service: ForecastingService, runIds: string[]) {
  try {
    const rows = await service.listForecastItemRows({ run_id: runIds }, { take: null, select: ["id"] })
    for (const part of chunks(rows.map((r) => r.id as string))) await service.deleteForecastItemRows(part)
  } catch {
    // Best effort: the next build's prune removes what is left.
  }
}

export async function latestRun(service: ForecastingService): Promise<RunRow | null> {
  const [run] = await service.listForecastRuns({}, { take: 1, order: { built_at: "DESC" } })
  return (run as RunRow) ?? null
}

// Item rows of a run are immutable once its run row exists, so each process
// keeps the parsed items of the latest run it has read. The cache is keyed on
// run id AND item_count, and only a COMPLETE read (row count == item_count) is
// cached, so a partial read is never served again. A rebuild in another
// process creates a new run id, which misses this cache.
let itemCache: { key: string; items: ForecastItem[] } | null = null

export function clearItemCache() {
  itemCache = null
}

const cacheKey = (run: { id: string; item_count: number }) => `${run.id}:${run.item_count}`

export async function runItems(service: ForecastingService, run: { id: string; item_count: number } | string): Promise<ForecastItem[]> {
  const ref = typeof run === "string" ? await runRef(service, run) : run
  const key = cacheKey(ref)
  if (itemCache?.key === key) return itemCache.items
  const rows = await service.listForecastItemRows({ run_id: ref.id }, { take: null, select: ["data"] })
  const items = rows.map((r) => r.data as ForecastItem)
  if (items.length === ref.item_count) itemCache = { key, items }
  return items
}

async function runRef(service: ForecastingService, id: string): Promise<{ id: string; item_count: number }> {
  const [row] = await service.listForecastRuns({ id }, { take: 1, select: ["id", "item_count"] })
  // Unknown run: read through, never cache.
  return row ? { id, item_count: Number(row.item_count) } : { id, item_count: -1 }
}
