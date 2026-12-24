import { type Db, queryRows } from "../search/db"
import type { DeviceInfo } from "./ua"
import type { Geo } from "./geo"
import { newId } from "./ingest-id"
import { enqueueIpLookup, ipLookupKey } from "./ip-info"
import type { Attribution, CleanBatch, CleanEvent } from "./validate"

// Writes one validated batch: upserts the visitor and inserts its events.
// Plain SQL with ON CONFLICT (not the module service) so that a retried beacon
// is ignored by the (visitor, event_key) unique index, the visitor row is one
// atomic upsert, and a batch is one round trip. The user agent arrives only as a
// keyed hash. The raw IP is stored (owner decision 2026-12-03) when the caller
// passes one from the trusted proxy chain, and a public address is queued for
// the background ipinfo lookup (ip-info.ts); the lookup never runs here.

export type IngestContext = {
  now: Date
  ip_hash: string | null
  ua_hash: string | null
  /** The raw public IP from clientIpOf (trusted proxy chain only), or null. */
  ip?: string | null
  geo: Geo
  device: DeviceInfo
  /** Looks up a real order for a `purchase` event; null = not a recent real order (the event is dropped). */
  verifyOrder: (orderId: string) => Promise<{ value: number; currency_code: string } | null>
}

export type IngestResult = { stored: number; dropped: number }

export { newId } from "./ingest-id"

/** A campaign or an outside referrer: the only landings that replace the visitor's last touch. */
export function isTouch(a: Attribution | null): boolean {
  return !!a && !!(a.utm_source || a.utm_medium || a.utm_campaign || a.referrer_host)
}

const EVENT_COLUMNS = [
  "id",
  "visitor_id",
  "session_id",
  "event_key",
  "type",
  "path",
  "occurred_at",
  "landing",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "referrer_host",
  "product_id",
  "variant_id",
  "order_id",
  "quantity",
  "value",
  "currency_code",
  "detail",
  "ip_hash",
  "ua_hash",
  "country",
  "region",
  "city",
  "params",
  "ip",
  "ip_key",
  "latitude",
  "longitude",
  "accuracy_m",
] as const

type EventRow = Record<(typeof EVENT_COLUMNS)[number], unknown>

export function buildEventRow(
  batch: CleanBatch,
  event: CleanEvent,
  ctx: IngestContext,
  purchase?: { value: number; currency_code: string }
): EventRow {
  const a = event.landing ? batch.attribution : null
  return {
    id: newId("vev"),
    visitor_id: batch.visitor_id,
    session_id: batch.session_id,
    event_key: event.event_key,
    type: event.type,
    path: event.path,
    occurred_at: new Date(ctx.now.getTime() - event.offset_ms),
    landing: event.landing,
    utm_source: a?.utm_source ?? null,
    utm_medium: a?.utm_medium ?? null,
    utm_campaign: a?.utm_campaign ?? null,
    referrer_host: a?.referrer_host ?? null,
    product_id: event.product_id,
    variant_id: event.variant_id,
    order_id: event.order_id,
    quantity: event.quantity,
    value: purchase?.value ?? null,
    currency_code: purchase?.currency_code ?? null,
    detail: event.detail,
    ip_hash: ctx.ip_hash,
    ua_hash: ctx.ua_hash,
    country: ctx.geo.country,
    region: ctx.geo.region,
    city: ctx.geo.city,
    params: event.params ? JSON.stringify(event.params) : null,
    ip: ctx.ip ?? null,
    ip_key: ipLookupKey(ctx.ip),
    latitude: null,
    longitude: null,
    accuracy_m: null,
  }
}

async function upsertVisitor(db: Db, batch: CleanBatch, ctx: IngestContext) {
  const landings = batch.events.filter((e) => e.landing)
  const a = batch.attribution
  const landingPath = a?.landing_path ?? landings[0]?.path ?? null
  const now = ctx.now
  await db.raw(
    `insert into visitor (
        id, first_seen_at, last_seen_at, session_count,
        first_utm_source, first_utm_medium, first_utm_campaign, first_utm_term, first_utm_content, first_referrer, first_landing_path,
        last_utm_source, last_utm_medium, last_utm_campaign, last_utm_term, last_utm_content, last_referrer, last_landing_path,
        device_type, browser, os, fingerprint_id, ip_hash, ua_hash, country, region, city, ip, ip_key, created_at, updated_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now(), now())
      on conflict (id) do update set
        last_seen_at = greatest(visitor.last_seen_at, excluded.last_seen_at),
        session_count = visitor.session_count + excluded.session_count,
        device_type = coalesce(excluded.device_type, visitor.device_type),
        browser = coalesce(excluded.browser, visitor.browser),
        os = coalesce(excluded.os, visitor.os),
        fingerprint_id = coalesce(excluded.fingerprint_id, visitor.fingerprint_id),
        ip_hash = coalesce(excluded.ip_hash, visitor.ip_hash),
        ua_hash = coalesce(excluded.ua_hash, visitor.ua_hash),
        country = coalesce(excluded.country, visitor.country),
        region = coalesce(excluded.region, visitor.region),
        city = coalesce(excluded.city, visitor.city),
        ip = coalesce(excluded.ip, visitor.ip),
        ip_key = case when excluded.ip is null then visitor.ip_key else excluded.ip_key end,
        deleted_at = null,
        updated_at = now()`,
    [
      batch.visitor_id,
      now,
      now,
      landings.length,
      a?.utm_source ?? null,
      a?.utm_medium ?? null,
      a?.utm_campaign ?? null,
      a?.utm_term ?? null,
      a?.utm_content ?? null,
      a?.referrer_host ?? null,
      landingPath,
      a?.utm_source ?? null,
      a?.utm_medium ?? null,
      a?.utm_campaign ?? null,
      a?.utm_term ?? null,
      a?.utm_content ?? null,
      a?.referrer_host ?? null,
      landingPath,
      ctx.device.device_type,
      ctx.device.browser,
      ctx.device.os,
      batch.fingerprint_id,
      ctx.ip_hash,
      ctx.ua_hash,
      ctx.geo.country,
      ctx.geo.region,
      ctx.geo.city,
      ctx.ip ?? null,
      ipLookupKey(ctx.ip),
    ]
  )
  // A visitor created by a customer link before any event has no first touch yet.
  if (landings.length > 0 && landingPath) {
    await db.raw(
      `update visitor set
         first_utm_source = ?, first_utm_medium = ?, first_utm_campaign = ?, first_utm_term = ?, first_utm_content = ?,
         first_referrer = ?, first_landing_path = ?
       where id = ? and first_landing_path is null`,
      [
        a?.utm_source ?? null,
        a?.utm_medium ?? null,
        a?.utm_campaign ?? null,
        a?.utm_term ?? null,
        a?.utm_content ?? null,
        a?.referrer_host ?? null,
        landingPath,
        batch.visitor_id,
      ]
    )
  }
  if (isTouch(a)) {
    await db.raw(
      `update visitor set
         last_utm_source = ?, last_utm_medium = ?, last_utm_campaign = ?, last_utm_term = ?, last_utm_content = ?,
         last_referrer = ?, last_landing_path = ?
       where id = ?`,
      [
        a?.utm_source ?? null,
        a?.utm_medium ?? null,
        a?.utm_campaign ?? null,
        a?.utm_term ?? null,
        a?.utm_content ?? null,
        a?.referrer_host ?? null,
        landingPath,
        batch.visitor_id,
      ]
    )
  }
}

async function insertRows(db: Db, rows: EventRow[], conflict: string) {
  if (rows.length === 0) {
    return 0
  }
  const one = `(${EVENT_COLUMNS.map((c) => (c === "params" ? "?::jsonb" : "?")).join(", ")}, now(), now())`
  const sql = `insert into visitor_event (${EVENT_COLUMNS.join(", ")}, created_at, updated_at)
    values ${rows.map(() => one).join(", ")} ${conflict}
    returning id`
  const bindings = rows.flatMap((r) => EVENT_COLUMNS.map((c) => r[c]))
  return (await queryRows(db, sql, bindings)).length
}

const IGNORE_DUPLICATE_KEY = "on conflict (visitor_id, event_key) where deleted_at is null do nothing"
const IGNORE_DUPLICATE_ORDER = "on conflict (order_id) where type = 'purchase' and deleted_at is null do nothing"

export async function ingestBatch(db: Db, batch: CleanBatch, ctx: IngestContext): Promise<IngestResult> {
  await upsertVisitor(db, batch, ctx)

  const plain: EventRow[] = []
  const purchases: EventRow[] = []
  let dropped = 0
  for (const event of batch.events) {
    if (event.type !== "purchase") {
      plain.push(buildEventRow(batch, event, ctx))
      continue
    }
    // A purchase is only recorded for a real, recent order, with the total taken from the order.
    const order = event.order_id ? await ctx.verifyOrder(event.order_id).catch(() => null) : null
    if (!order) {
      dropped++
      continue
    }
    purchases.push(buildEventRow(batch, event, ctx, order))
  }

  let stored = await insertRows(db, plain, IGNORE_DUPLICATE_KEY)
  for (const row of purchases) {
    // One purchase row per order: a second visitor (or a refresh) claiming it is ignored.
    stored += await insertRows(db, [row], IGNORE_DUPLICATE_ORDER)
  }
  if (stored > 0 && ctx.ip) {
    await enqueueIpLookup(db, ctx.ip, ctx.now)
  }
  return { stored, dropped }
}
