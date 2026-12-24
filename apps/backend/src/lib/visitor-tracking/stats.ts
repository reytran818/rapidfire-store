import { type Db, queryRows } from "../search/db"
import { BUSINESS_TZ } from "./config"
import { buildFunnel, depthCountsFromDepths, type FunnelRow } from "./funnel"

// Dashboard and daily-archive queries over visitor_event. Every figure counts
// visitors (the first-party cookie), not people: one person on two browsers is
// two visitors until they sign in on both.

export type Window = { start: Date; end: Date }

const num = (v: unknown) => Number(v ?? 0)
const LA_DAY = `to_char(e.occurred_at at time zone '${BUSINESS_TZ}', 'YYYY-MM-DD')`

export type Totals = {
  visitors: number
  sessions: number
  new_visitors: number
  returning_visitors: number
  page_views: number
  product_views: number
  add_to_carts: number
  begin_checkouts: number
  purchases: number
  revenue: number
}

export type Breakdown = {
  top_pages: { path: string; views: number; visitors: number }[]
  top_products: { product_id: string; views: number; visitors: number; add_to_carts: number }[]
  sources: { source: string; medium: string; sessions: number; visitors: number; purchases: number }[]
  campaigns: { campaign: string; source: string; medium: string; sessions: number; purchases: number }[]
  devices: { device_type: { name: string; visitors: number }[]; browser: { name: string; visitors: number }[]; os: { name: string; visitors: number }[] }
  countries: { country: string; visitors: number }[]
  cities: { city: string; region: string | null; country: string | null; visitors: number }[]
}

export async function totalsFor(db: Db, w: Window): Promise<Totals> {
  const [row] = await queryRows(
    db,
    `select
       count(distinct e.visitor_id) as visitors,
       count(distinct e.session_id) as sessions,
       count(*) filter (where e.type = 'page_view') as page_views,
       count(*) filter (where e.type = 'product_view') as product_views,
       coalesce(sum(e.quantity) filter (where e.type = 'add_to_cart'), 0) as add_to_carts,
       count(*) filter (where e.type = 'begin_checkout') as begin_checkouts,
       count(*) filter (where e.type = 'purchase') as purchases,
       coalesce(sum(e.value) filter (where e.type = 'purchase'), 0) as revenue
     from visitor_event e
     where e.deleted_at is null and e.occurred_at >= ? and e.occurred_at < ?`,
    [w.start, w.end]
  )
  const [fresh] = await queryRows(
    db,
    `select count(distinct e.visitor_id) as n
     from visitor_event e join visitor v on v.id = e.visitor_id
     where e.deleted_at is null and e.occurred_at >= ? and e.occurred_at < ? and v.first_seen_at >= ? and v.first_seen_at < ?`,
    [w.start, w.end, w.start, w.end]
  )
  const visitors = num(row?.visitors)
  const newVisitors = Math.min(visitors, num(fresh?.n))
  return {
    visitors,
    sessions: num(row?.sessions),
    new_visitors: newVisitors,
    returning_visitors: visitors - newVisitors,
    page_views: num(row?.page_views),
    product_views: num(row?.product_views),
    add_to_carts: num(row?.add_to_carts),
    begin_checkouts: num(row?.begin_checkouts),
    purchases: num(row?.purchases),
    revenue: Math.round(num(row?.revenue) * 100) / 100,
  }
}

export async function funnelFor(db: Db, w: Window): Promise<FunnelRow[]> {
  const rows = await queryRows(
    db,
    `select depth, count(*) as n from (
       select e.visitor_id,
              max(case e.type when 'purchase' then 4 when 'begin_checkout' then 3 when 'add_to_cart' then 2 when 'product_view' then 1 else 0 end) as depth
       from visitor_event e
       where e.deleted_at is null and e.occurred_at >= ? and e.occurred_at < ?
       group by e.visitor_id) t
     group by depth`,
    [w.start, w.end]
  )
  const counts = [0, 0, 0, 0, 0]
  for (const r of rows) {
    counts[Math.min(4, Math.max(0, num(r.depth)))] += num(r.n)
  }
  return buildFunnel(counts)
}

export async function dailyFor(db: Db, w: Window) {
  const rows = await queryRows(
    db,
    `select ${LA_DAY} as day,
       count(distinct e.visitor_id) as visitors,
       count(distinct e.session_id) as sessions,
       count(distinct e.visitor_id) filter (where to_char(v.first_seen_at at time zone '${BUSINESS_TZ}', 'YYYY-MM-DD') = ${LA_DAY}) as new_visitors,
       count(*) filter (where e.type = 'page_view') as page_views,
       count(*) filter (where e.type = 'purchase') as purchases,
       coalesce(sum(e.value) filter (where e.type = 'purchase'), 0) as revenue
     from visitor_event e left join visitor v on v.id = e.visitor_id
     where e.deleted_at is null and e.occurred_at >= ? and e.occurred_at < ?
     group by 1 order by 1`,
    [w.start, w.end]
  )
  return rows.map((r) => ({
    day: String(r.day),
    visitors: num(r.visitors),
    sessions: num(r.sessions),
    new_visitors: Math.min(num(r.new_visitors), num(r.visitors)),
    returning_visitors: Math.max(0, num(r.visitors) - num(r.new_visitors)),
    page_views: num(r.page_views),
    purchases: num(r.purchases),
    revenue: Math.round(num(r.revenue) * 100) / 100,
  }))
}

export async function breakdownFor(db: Db, w: Window, limit = 15): Promise<Breakdown> {
  const range = [w.start, w.end]
  const where = `e.deleted_at is null and e.occurred_at >= ? and e.occurred_at < ?`
  const [pages, products, carts, sources, campaigns, devices, browsers, systems, countries, cities] = await Promise.all([
    queryRows(
      db,
      `select e.path, count(*) as views, count(distinct e.visitor_id) as visitors from visitor_event e
       where ${where} and e.type = 'page_view' and e.path is not null group by e.path order by views desc, e.path limit ${limit}`,
      range
    ),
    queryRows(
      db,
      `select e.product_id, count(*) as views, count(distinct e.visitor_id) as visitors from visitor_event e
       where ${where} and e.type = 'product_view' and e.product_id is not null group by e.product_id order by views desc, e.product_id limit ${limit}`,
      range
    ),
    queryRows(
      db,
      `select e.product_id, coalesce(sum(e.quantity), 0) as adds from visitor_event e
       where ${where} and e.type = 'add_to_cart' and e.product_id is not null group by e.product_id`,
      range
    ),
    queryRows(
      db,
      `select coalesce(l.utm_source, l.referrer_host, 'direct') as source,
              coalesce(l.utm_medium, case when l.referrer_host is not null then 'referral' else 'none' end) as medium,
              count(distinct l.session_id) as sessions,
              count(distinct l.visitor_id) as visitors,
              count(distinct p.order_id) as purchases
       from visitor_event l
       left join visitor_event p on p.session_id = l.session_id and p.visitor_id = l.visitor_id and p.type = 'purchase' and p.deleted_at is null
       where l.deleted_at is null and l.occurred_at >= ? and l.occurred_at < ? and l.type = 'page_view' and l.landing = true
       group by 1, 2 order by sessions desc, 1 limit ${limit}`,
      range
    ),
    queryRows(
      db,
      `select l.utm_campaign as campaign, coalesce(l.utm_source, '') as source, coalesce(l.utm_medium, '') as medium,
              count(distinct l.session_id) as sessions, count(distinct p.order_id) as purchases
       from visitor_event l
       left join visitor_event p on p.session_id = l.session_id and p.visitor_id = l.visitor_id and p.type = 'purchase' and p.deleted_at is null
       where l.deleted_at is null and l.occurred_at >= ? and l.occurred_at < ? and l.type = 'page_view' and l.landing = true and l.utm_campaign is not null
       group by 1, 2, 3 order by sessions desc, 1 limit ${limit}`,
      range
    ),
    deviceBreakdown(db, w, "device_type"),
    deviceBreakdown(db, w, "browser"),
    deviceBreakdown(db, w, "os"),
    queryRows(
      db,
      `select e.country, count(distinct e.visitor_id) as visitors from visitor_event e
       where ${where} and e.country is not null group by e.country order by visitors desc, e.country limit ${limit}`,
      range
    ),
    queryRows(
      db,
      `select e.city, max(e.region) as region, max(e.country) as country, count(distinct e.visitor_id) as visitors from visitor_event e
       where ${where} and e.city is not null group by e.city order by visitors desc, e.city limit ${limit}`,
      range
    ),
  ])
  const adds = new Map(carts.map((r) => [String(r.product_id), num(r.adds)]))
  return {
    top_pages: pages.map((r) => ({ path: String(r.path), views: num(r.views), visitors: num(r.visitors) })),
    top_products: products.map((r) => ({
      product_id: String(r.product_id),
      views: num(r.views),
      visitors: num(r.visitors),
      add_to_carts: adds.get(String(r.product_id)) ?? 0,
    })),
    sources: sources.map((r) => ({
      source: String(r.source),
      medium: String(r.medium),
      sessions: num(r.sessions),
      visitors: num(r.visitors),
      purchases: num(r.purchases),
    })),
    campaigns: campaigns.map((r) => ({
      campaign: String(r.campaign),
      source: String(r.source),
      medium: String(r.medium),
      sessions: num(r.sessions),
      purchases: num(r.purchases),
    })),
    devices: { device_type: devices, browser: browsers, os: systems },
    countries: countries.map((r) => ({ country: String(r.country), visitors: num(r.visitors) })),
    cities: cities.map((r) => ({
      city: String(r.city),
      region: (r.region as string | null) ?? null,
      country: (r.country as string | null) ?? null,
      visitors: num(r.visitors),
    })),
  }
}

async function deviceBreakdown(db: Db, w: Window, column: "device_type" | "browser" | "os") {
  const rows = await queryRows(
    db,
    `select coalesce(v.${column}, 'unknown') as name, count(distinct e.visitor_id) as visitors
     from visitor_event e left join visitor v on v.id = e.visitor_id
     where e.deleted_at is null and e.occurred_at >= ? and e.occurred_at < ?
     group by 1 order by visitors desc, 1 limit 10`,
    [w.start, w.end]
  )
  return rows.map((r) => ({ name: String(r.name), visitors: num(r.visitors) }))
}

/** The earliest Los Angeles day that still has event rows, or null. */
export async function firstEventDay(db: Db): Promise<string | null> {
  const [row] = await queryRows(
    db,
    `select to_char(min(occurred_at) at time zone '${BUSINESS_TZ}', 'YYYY-MM-DD') as day from visitor_event where deleted_at is null`
  )
  return (row?.day as string | null) ?? null
}

export { depthCountsFromDepths }
