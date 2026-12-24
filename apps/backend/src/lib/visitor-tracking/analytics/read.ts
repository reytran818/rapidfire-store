import { safeSearchText } from "../../forecasting/search-text"
import { MIN_SEARCH_SOURCES } from "../../forecasting/config"
import { type Db, queryRows } from "../../search/db"
import { isTrackingEnabled, retentionDays } from "../config"
import { cleanParams, type ClientEventType } from "../validate"
import type { AnalyticsQuery, Period } from "./range"
import { funnelRows, ratio, summarizeMoney } from "./metrics"
import { CELL_DEGREES, PRIVACY_FLOOR, ZIP_CELLS } from "./heatmap"
import { OVERVIEW_SQL, VISITOR_MAP_SQL, ORDER_MAP_SQL } from "./queries"
import type { AnalyticsReport, Overview } from "./types"

async function overview(db: Db, p: Period): Promise<Overview> {
  const [row] = await queryRows(db, OVERVIEW_SQL, [p.start, p.end, p.end, p.start, p.start])
  const demand = await queryRows(
    db,
    `with selected as materialized (
    select query,zero_result,source_hashes from search_demand where deleted_at is null and day>=? and day<=?
  ), totals as (select query,sum(zero_result)::int as zero_results from selected group by query),
  sources as (select query,count(distinct h)::int as n from selected cross join lateral unnest(source_hashes) h group by query)
  select t.query,t.zero_results from totals t join sources s using(query) where t.zero_results>0 and s.n>=?
  order by t.zero_results desc,t.query limit 200`,
    [p.from, p.to, MIN_SEARCH_SOURCES]
  )
  const terms = new Map<string, number>()
  for (const r of demand) {
    const term = safeSearchText(r.query)
    if (term) terms.set(term, (terms.get(term) ?? 0) + r.zero_results)
  }
  return {
    search_terms: [...terms]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 20)
      .map(([term, zero_results]) => ({ term, zero_results })),
    totals: { ...row.totals, conversion_rate: ratio(row.totals.buyers, row.totals.visitors) },
    money: summarizeMoney(row.money),
    funnel: funnelRows(row.funnel_counts),
    daily: row.daily,
    breakdowns: row.breakdowns,
    products: row.products,
    network: row.network,
  }
}

export async function readAnalytics(db: Db, q: AnalyticsQuery): Promise<AnalyticsReport> {
  const report: AnalyticsReport = {
    range: {
      from: q.current.from,
      to: q.current.to,
      compare_from: q.previous?.from ?? null,
      compare_to: q.previous?.to ?? null,
      timezone: "America/Los_Angeles",
    },
    tracking_enabled: isTrackingEnabled(),
    retention_days: retentionDays(),
  }
  if (q.view === "overview") {
    report.overview = await overview(db, q.current)
    if (q.previous) report.previous = await overview(db, q.previous)
  } else if (q.view === "explorer") {
    const rows = await queryRows(
      db,
      `select e.type as event,coalesce(e.params,'{}'::jsonb) as params,
      count(*)::int as events,count(distinct e.visitor_id)::int as visitors
      from generate_series(?::timestamptz,?::timestamptz-interval '1 microsecond',interval '7 days') window_start
      cross join lateral (
        select ev.type,ev.params,ev.visitor_id collate "C" as visitor_id from visitor_event ev
        where ev.deleted_at is null and ev.occurred_at>=window_start
          and ev.occurred_at<least(window_start+interval '7 days',?::timestamptz)
          ${q.event ? "and ev.type=?" : ""} ${q.params ? "and ev.params @> ?::jsonb" : ""} offset 0
      ) e join visitor v on v.id=e.visitor_id and v.deleted_at is null
      group by e.type,e.params order by events desc,e.type,e.params limit 51 offset ?`,
      [
        q.current.start,
        q.current.end,
        q.current.end,
        ...(q.event ? [q.event] : []),
        ...(q.params ? [JSON.stringify(q.params)] : []),
        q.offset,
      ]
    )
    report.explorer = {
      rows: rows.slice(0, 50).map((r) => ({
        event: r.event,
        params: cleanParams(r.event as ClientEventType, r.params) ?? {},
        events: r.events,
        visitors: r.visitors,
      })),
      has_more: rows.length > 50,
      offset: q.offset,
    }
  } else {
    const [row] =
      q.view === "visitors"
        ? await queryRows(db, VISITOR_MAP_SQL, [
            q.current.start,
            q.current.end,
            q.current.end,
            q.device,
            q.device,
            q.cohort,
            q.cohort,
          ])
        : await queryRows(db, ORDER_MAP_SQL, [
            ZIP_CELLS,
            q.weight,
            q.current.start,
            q.current.end,
            q.current.end,
            q.weight,
            q.currency,
          ])
    report.map = {
      bins: row.bins,
      cell_degrees: CELL_DEGREES,
      minimum: PRIVACY_FLOOR,
      currency: q.currency,
      weight: q.view === "visitors" ? "count" : q.weight,
    }
    if (q.view === "visitors") {
      // Source shares describe released bins only. Complementary suppression: if either is 1 or 2, hide both.
      const suppressed = (row.device > 0 && row.device < PRIVACY_FLOOR) || (row.ip > 0 && row.ip < PRIVACY_FLOOR)
      report.map.sources = { device: suppressed ? null : row.device, ip: suppressed ? null : row.ip }
    }
  }
  return report
}
