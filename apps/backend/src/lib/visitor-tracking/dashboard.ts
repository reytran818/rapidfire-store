import type { Db } from "../search/db"
import { queryRows } from "../search/db"
import { retentionDays } from "./config"
import { addDays, daysBetween, laDay, laDayStart } from "./days"
import { type Breakdown, breakdownFor, dailyFor, firstEventDay, funnelFor, totalsFor } from "./stats"
import type { FunnelRow } from "./funnel"

export const MAX_RANGE_DAYS = 365

export function parseDays(raw: unknown, fallback = 30): number {
  const value = Array.isArray(raw) ? raw[0] : raw
  const n = typeof value === "string" ? Number.parseInt(value, 10) : typeof value === "number" ? value : NaN
  if (!Number.isFinite(n) || n < 1) return fallback
  return Math.min(MAX_RANGE_DAYS, Math.floor(n))
}

export type DailyPoint = {
  day: string
  visitors: number
  sessions: number
  new_visitors: number
  returning_visitors: number
  page_views: number
  purchases: number
  revenue: number
  source: "events" | "archive" | "none"
}

export type Dashboard = {
  range: { from_day: string; to_day: string; days: number; timezone: string; retention_days: number; events_from_day: string | null }
  totals: Awaited<ReturnType<typeof totalsFor>>
  daily: DailyPoint[]
  funnel: FunnelRow[]
} & Breakdown

/** Merges live per-day rows with archived days that no longer have events. */
export function mergeDaily(
  days: readonly string[],
  live: readonly Omit<DailyPoint, "source">[],
  archive: readonly Omit<DailyPoint, "source">[]
): DailyPoint[] {
  const liveBy = new Map(live.map((r) => [r.day, r]))
  const archiveBy = new Map(archive.map((r) => [r.day, r]))
  return days.map((day) => {
    const l = liveBy.get(day)
    if (l) return { ...l, source: "events" as const }
    const a = archiveBy.get(day)
    if (a) return { ...a, source: "archive" as const }
    return {
      day,
      visitors: 0,
      sessions: 0,
      new_visitors: 0,
      returning_visitors: 0,
      page_views: 0,
      purchases: 0,
      revenue: 0,
      source: "none" as const,
    }
  })
}

export async function buildDashboard(db: Db, input: { days: number; now: Date }): Promise<Dashboard> {
  const toDay = laDay(input.now)
  const fromDay = addDays(toDay, -(input.days - 1))
  const w = { start: laDayStart(fromDay), end: laDayStart(addDays(toDay, 1)) }
  const [totals, funnel, liveDaily, breakdown, eventsFrom, archiveRows] = await Promise.all([
    totalsFor(db, w),
    funnelFor(db, w),
    dailyFor(db, w),
    breakdownFor(db, w, 15),
    firstEventDay(db),
    queryRows(db, `select * from visitor_daily_stat where deleted_at is null and day >= ? and day <= ? order by day`, [fromDay, toDay]),
  ])
  const archive = archiveRows.map((r) => ({
    day: String(r.day),
    visitors: Number(r.visitors),
    sessions: Number(r.sessions),
    new_visitors: Number(r.new_visitors),
    returning_visitors: Number(r.returning_visitors),
    page_views: Number(r.page_views),
    purchases: Number(r.purchases),
    revenue: Number(r.revenue),
  }))
  return {
    range: {
      from_day: fromDay,
      to_day: toDay,
      days: input.days,
      timezone: "America/Los_Angeles",
      retention_days: retentionDays(),
      events_from_day: eventsFrom,
    },
    totals,
    daily: mergeDaily(daysBetween(fromDay, toDay), liveDaily, archive),
    funnel,
    ...breakdown,
  }
}
