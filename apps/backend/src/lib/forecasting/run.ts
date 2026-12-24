import type { ILockingModule } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { buildForecast } from "./build"
import { isTesterOrder, loadTesterFilter } from "../staff/notes"
import { loadBrandNames, loadCatalog, loadInventory, loadRemovalMovements, loadOpenCarts, loadOrders, loadWarehouseId, type QueryLike } from "./sources"
import {
  clearItemCache,
  forecastingService,
  type ForecastingService,
  loadSearchDemand,
  loadSettings,
  loadStockHistory,
  recordStockDay,
  type RunRow,
  saveRun,
} from "./store"
import type { ForecastResult } from "./types"

type Scope = { resolve<T = unknown>(key: string): T }

/** Distributed lock key: the nightly job, "Rebuild now", the first view and the brief's rebuild never overlap. */
export const BUILD_LOCK_KEY = "forecasting:build"
/** A build normally takes seconds; this only bounds how long a dead holder's lock lingers. */
const BUILD_LOCK_EXPIRE_SECONDS = 15 * 60

/** Another forecast build holds the lock and did not finish within the wait. */
export class ForecastBusyError extends Error {
  constructor() {
    super("A forecast build is already running")
    this.name = "ForecastBusyError"
  }
}

function lockingOf(scope: Scope): ILockingModule | null {
  try {
    return scope.resolve<ILockingModule>(Modules.LOCKING)
  } catch {
    return null
  }
}

export type RunOutcome = { run: RunRow; result: ForecastResult; stock_rows_written: number }

/**
 * Reads Medusa (read-only), records today's stock, builds the forecast and
 * stores it as a new run. Used by the nightly job, "Rebuild now", the first
 * view and the weekly brief. Builds are serialised by a distributed lock
 * (Medusa locking module; Redis in production): a caller that cannot get it
 * within `waitSeconds` (default 1: the nightly job just skips; "Rebuild now"
 * waits longer) gets a ForecastBusyError.
 */
export async function runForecast(
  scope: Scope,
  options: { trigger: string; now?: number; service?: ForecastingService; waitSeconds?: number } = { trigger: "manual" }
): Promise<RunOutcome> {
  const locking = lockingOf(scope)
  if (!locking) return build(scope, options)
  try {
    return await locking.execute(BUILD_LOCK_KEY, () => build(scope, options), {
      timeout: Math.max(1, options.waitSeconds ?? 1),
      expire: BUILD_LOCK_EXPIRE_SECONDS,
    })
  } catch (error) {
    // "Timed-out acquiring lock." (all providers on timeout) or "Failed to acquire lock for key ...".
    if (/timed[- ]out acquiring lock|failed to acquire lock/i.test((error as Error)?.message ?? "")) throw new ForecastBusyError()
    throw error
  }
}

async function build(
  scope: Scope,
  options: { trigger: string; now?: number; service?: ForecastingService }
): Promise<RunOutcome> {
  const started = Date.now()
  const now = options.now ?? Date.now()
  const query = scope.resolve<QueryLike>(ContainerRegistrationKeys.QUERY)
  const service = options.service ?? forecastingService(scope)

  const [settings, products, inventory, locationId, allOrders, carts, brandNames] = await Promise.all([
    loadSettings(service),
    loadCatalog(query),
    loadInventory(query),
    loadWarehouseId(query),
    loadOrders(query, now),
    loadOpenCarts(query, now),
    loadBrandNames(query),
  ])

  // Staff-flagged test orders and tester customers never count as demand (parity T8, lib/staff/notes.ts).
  const testers = await loadTesterFilter(scope)
  const orders = allOrders.filter((order) => !isTesterOrder(order, testers))

  // Today's observation first, so this run already uses it.
  const stockRows = await recordStockDay(service, inventory, locationId, now)
  const [stockHistory, searchDemand] = await Promise.all([loadStockHistory(service, now), loadSearchDemand(service, now)])

  const removals = await loadRemovalMovements(query, now, locationId)
  const result = buildForecast({
    removals,
    now,
    settings,
    products,
    inventory,
    locationId,
    orders,
    carts,
    stockHistory,
    searchDemand,
    brandNames,
  })
  const run = await saveRun(service, result, {
    trigger: options.trigger,
    duration_ms: Date.now() - started,
    settings,
    now,
  })
  clearItemCache()
  return { run, result, stock_rows_written: stockRows }
}
