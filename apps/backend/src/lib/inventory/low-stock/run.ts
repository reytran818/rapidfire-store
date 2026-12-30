import { dayKey } from "../../forecasting/engine"
import { businessClock } from "../../forecasting/schedule"
import { forecastingService, loadSettings } from "../../forecasting/store"
import { stored } from "../../shop-settings/snapshot"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig } from "../../email/config"
import { recipientsFor } from "../../email/recipients"
import { digest, type ResolverContainer, sendEmail } from "../../email/send"
import { rowsOf, type KnexLike } from "../ledger-store"
import { loadCatalogIndex } from "../restock/catalog-index"
import { dbOf, warehouseId } from "../settle"
import { buildDigest, hasContent, LOW_STOCK_DIGEST_TEMPLATE, LOW_STOCK_DIGEST_TRIGGER, renderLowStockDigest } from "./digest"
import { evaluateProductStock, evaluateStock, type ProductStockRow, type StockRow } from "./evaluate"

type Scope = { resolve<T = unknown>(key: string): T }

/** The store-wide default alert level (Buying settings; 5 until staff change it). */
export async function loadDefaultThreshold(scope: Scope): Promise<number> {
  const settings = await loadSettings(forecastingService(scope))
  return settings.default_low_stock_threshold
}

export async function loadStockRows(scope: Scope): Promise<{ rows: StockRow[]; default_threshold: number; location_id: string | null }> {
  const db = dbOf(scope) as KnexLike
  const [locationId, defaultThreshold] = await Promise.all([warehouseId(db), loadDefaultThreshold(scope)])
  if (!locationId) return { rows: [], default_threshold: defaultThreshold, location_id: null }
  const index = await loadCatalogIndex(db, locationId)
  return { rows: evaluateStock(index, defaultThreshold), default_threshold: defaultThreshold, location_id: locationId }
}

/**
 * One product's stock, per size, with explicit states (including no_stock_level). The catalog index is built for
 * this product's inventory items only, so a per-question call does not scan every item.
 */
export async function loadProductStock(
  scope: Scope,
  productId: string
): Promise<{ items: ProductStockRow[]; default_threshold: number; location_id: string | null }> {
  const db = dbOf(scope) as KnexLike
  const [locationId, defaultThreshold] = await Promise.all([warehouseId(db), loadDefaultThreshold(scope)])
  if (!locationId) return { items: [], default_threshold: defaultThreshold, location_id: null }
  const index = await loadCatalogIndex(db, locationId, { productId })
  return { items: evaluateProductStock(index, productId, defaultThreshold), default_threshold: defaultThreshold, location_id: locationId }
}

/** Items whose availability fell from above zero to zero or below in the last `hours`, per the ledger. */
export async function newlyOutOfStockIds(db: KnexLike, locationId: string, hours = 26): Promise<Set<string>> {
  const rows = rowsOf(
    await db.raw(
      `select distinct inventory_item_id from inventory_movement
        where location_id = ? and created_at >= now() - (? || ' hours')::interval
          and (stocked_before - reserved_before) > 0 and (stocked_after - reserved_after) <= 0`,
      [locationId, String(hours)]
    )
  )
  return new Set(rows.map((r) => r.inventory_item_id as string))
}

export const DIGEST_HOUR = Number(process.env.LOW_STOCK_DIGEST_HOUR ?? 8)

/** True from DIGEST_HOUR (default 08:00) America/Los_Angeles onwards; the job wakes often and acts once per LA day. */
/** The hour staff chose in Admin > Shop settings, else the server value, else 8. */
export const digestHour = (): number => stored<number>("alerts.low_stock_hour") ?? DIGEST_HOUR

export function isDigestWindow(now: number, hour: number = digestHour()): boolean {
  return businessClock(now).hour >= hour
}

export function digestEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  // The stored switch (Admin > Shop settings) overlays only the real environment; a caller's own env is read as it is.
  const own = env === process.env ? stored<boolean>("alerts.low_stock_enabled") : undefined
  if (own !== undefined) return own
  return (env.LOW_STOCK_DIGEST ?? "on").toLowerCase() !== "off"
}

export type DigestResult = {
  status: "disabled" | "not_in_window" | "nothing_low" | "no_recipients" | "sent"
  out: number
  low: number
  no_stock_level: number
  sent: number
  skipped: number
  failed: number
}

/**
 * Emails the digest to STAFF_ALERT_EMAILS: at most one per recipient per Los Angeles day
 * (the idempotency key carries the day), nothing when no item is low. Safe to call any
 * number of times a day. Counts only in the result; no addresses.
 */
export async function runLowStockDigest(
  scope: Scope,
  options: { now?: number; force?: boolean; config?: EmailRuntimeConfig } = {}
): Promise<DigestResult> {
  const now = options.now ?? Date.now()
  const empty = { out: 0, low: 0, no_stock_level: 0, sent: 0, skipped: 0, failed: 0 }
  if (!digestEnabled()) return { status: "disabled", ...empty }
  if (!options.force && !isDigestWindow(now)) return { status: "not_in_window", ...empty }
  const config = options.config ?? loadEmailRuntimeConfig()
  const { rows, location_id } = await loadStockRows(scope)
  if (!location_id) return { status: "nothing_low", ...empty }
  const newly = await newlyOutOfStockIds(dbOf(scope) as KnexLike, location_id)
  return deliverDigest(scope, rows, newly, config, now)
}

/** The sending half of the digest (separate so it can be tested without a database). */
export async function deliverDigest(
  scope: ResolverContainer,
  rows: StockRow[],
  newlyOutIds: ReadonlySet<string>,
  config: EmailRuntimeConfig,
  now: number
): Promise<DigestResult> {
  const content = buildDigest(rows, newlyOutIds)
  const base = { out: content.counts.out, low: content.counts.low, no_stock_level: content.counts.no_stock_level }
  if (!hasContent(content)) return { status: "nothing_low", ...base, sent: 0, skipped: 0, failed: 0 }
  if (recipientsFor(config, "low_stock").length === 0) return { status: "no_recipients", ...base, sent: 0, skipped: 0, failed: 0 }

  const day = dayKey(now)
  const rendered = renderLowStockDigest(content, day, config)
  const counts = { sent: 0, skipped: 0, failed: 0 }
  for (const to of recipientsFor(config, "low_stock")) {
    const result = await sendEmail(
      scope,
      {
        to,
        template: LOW_STOCK_DIGEST_TEMPLATE,
        rendered,
        idempotencyKey: `${LOW_STOCK_DIGEST_TEMPLATE}:${day}:${digest(to, 10)}`,
        trigger: LOW_STOCK_DIGEST_TRIGGER,
        resource: { type: "low_stock_digest", id: day },
      },
      config
    )
    counts[result.status]++
  }
  return { status: "sent", ...base, ...counts }
}
