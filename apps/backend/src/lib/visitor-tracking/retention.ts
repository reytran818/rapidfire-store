import { type Db, queryRows } from "../search/db"
import { addDays, laDay, laDayStart } from "./days"
import { breakdownFor, funnelFor, totalsFor } from "./stats"
import { newId } from "./ingest"

// Retention: aggregate a day into visitor_daily_stat, THEN delete its events.
// The order matters: a day's events are only deleted after its archive row has
// been written in the same run, so history keeps its totals.

export type RetentionPlan = {
  /** Days to (re)write into visitor_daily_stat, oldest first: every day about to be deleted, plus yesterday. */
  aggregate: string[]
  /** Events strictly before this instant are deleted (start of the oldest kept Los Angeles day). */
  delete_before: Date
}

/**
 * `eventDays` = Los Angeles days that currently have events. Keeps the last
 * `retentionDays` days including today; a day older than that is aggregated
 * (again, to include late arrivals) and then deleted. Yesterday is always
 * aggregated so the dashboard has complete daily rows. Today is never touched.
 */
export function planRetention(input: { now: Date; retentionDays: number; eventDays: readonly string[] }): RetentionPlan {
  const today = laDay(input.now)
  const oldestKept = addDays(today, -(input.retentionDays - 1))
  const yesterday = addDays(today, -1)
  const expired = input.eventDays.filter((d) => d < oldestKept && d < today)
  const days = new Set(expired)
  days.add(yesterday)
  return { aggregate: [...days].sort(), delete_before: laDayStart(oldestKept) }
}

/** Writes (or rewrites) one day's archive row. */
export async function aggregateDay(db: Db, day: string): Promise<void> {
  const w = { start: laDayStart(day), end: laDayStart(addDays(day, 1)) }
  const [totals, funnel, breakdown] = await Promise.all([totalsFor(db, w), funnelFor(db, w), breakdownFor(db, w, 25)])
  await db.raw(
    `insert into visitor_daily_stat (id, day, visitors, sessions, new_visitors, returning_visitors, page_views,
        product_viewers, cart_adders, checkout_starters, purchasers, purchases, revenue, breakdown, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, now(), now())
     on conflict (day) where deleted_at is null do update set
        visitors = excluded.visitors, sessions = excluded.sessions, new_visitors = excluded.new_visitors,
        returning_visitors = excluded.returning_visitors, page_views = excluded.page_views,
        product_viewers = excluded.product_viewers, cart_adders = excluded.cart_adders,
        checkout_starters = excluded.checkout_starters, purchasers = excluded.purchasers, purchases = excluded.purchases,
        revenue = excluded.revenue, breakdown = excluded.breakdown, updated_at = now()`,
    [
      newId("vds"),
      day,
      totals.visitors,
      totals.sessions,
      totals.new_visitors,
      totals.returning_visitors,
      totals.page_views,
      funnel[1].visitors,
      funnel[2].visitors,
      funnel[3].visitors,
      funnel[4].visitors,
      totals.purchases,
      totals.revenue,
      JSON.stringify(breakdown),
    ]
  )
}

/** How long a cache row nothing refers to is kept (a beacon's event write may still be in flight). */
export const UNREFERENCED_IP_GRACE_MS = 86_400_000

export type RetentionResult = { aggregated: string[]; deleted_events: number; deleted_visitors: number; deleted_ip_info: number }

export async function runRetention(db: Db, input: { now: Date; retentionDays: number }): Promise<RetentionResult> {
  const rows = await queryRows(
    db,
    `select distinct to_char(occurred_at at time zone 'America/Los_Angeles', 'YYYY-MM-DD') as day from visitor_event where deleted_at is null`
  )
  const plan = planRetention({ now: input.now, retentionDays: input.retentionDays, eventDays: rows.map((r) => String(r.day)) })
  for (const day of plan.aggregate) {
    await aggregateDay(db, day)
  }
  const gone = await queryRows(db, `delete from visitor_event where occurred_at < ? returning id`, [plan.delete_before])
  // A visitor not seen since before the cut-off has no events left; its keyed hashes go with it.
  const visitors = await queryRows(db, `delete from visitor where last_seen_at < ? returning id`, [plan.delete_before])
  // An ipinfo row goes once no kept event or visitor carries its key and it has not been seen for a day (the day
  // covers a beacon whose event write is still in flight). Every live key is carried by an event, so a row nothing
  // refers to (events aged out, or erased by a data request) is not kept for the whole retention period.
  const ipRows = await queryRows(
    db,
    `delete from ip_info i where (i.last_seen_at is null or i.last_seen_at < ?)
       and not exists (select 1 from visitor_event e where e.ip_key = i.ip_key)
       and not exists (select 1 from visitor v where v.ip_key = i.ip_key)
     returning id`,
    [new Date(input.now.getTime() - UNREFERENCED_IP_GRACE_MS)]
  )
  // The lookup budget only needs the last 24 hours.
  await db.raw(`delete from ip_lookup_usage where minute < ?`, [new Date(input.now.getTime() - 2 * 86_400_000)])
  return { aggregated: plan.aggregate, deleted_events: gone.length, deleted_visitors: visitors.length, deleted_ip_info: ipRows.length }
}
