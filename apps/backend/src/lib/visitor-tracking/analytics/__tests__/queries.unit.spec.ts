import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../../__tests__/pglite"
import { fixtureSchema, FIXTURE } from "./database-fixture"
import { readAnalytics } from "../read"
import { parseAnalyticsQuery } from "../range"
import type { Db } from "../../../search/db"
import { matchRoute } from "../../../staff/route-policy"
import { ROLES, roleCan } from "../../../staff/roles"

let pg: PGlite
let db: Db
const q = (extra = {}) => parseAnalyticsQuery({ from: "2026-12-01", to: "2026-12-01", compare: "none", ...extra })
// Only the boot gets the PGlite limit; the setup after it keeps its own.
beforeAll(async () => {
  pg = await newPGlite()
  await pg.waitReady
}, PGLITE_TIMEOUT_MS)
beforeAll(async () => {
  await pg.exec(await fixtureSchema())
  db = {
    raw: async (sql, bindings = []) => {
      let n = 0
      return pg.query(
        sql.replace(/\?/g, () => `$${++n}`),
        [...bindings]
      )
    },
  }
}, 120_000)
afterAll(async () => {
  await pg?.close()
}, 30_000)
beforeEach(async () => {
  await pg.exec(
    `truncate visitor_event,visitor,ip_info,"order",order_address,order_summary,order_item,order_line_item,product,search_demand;`
  )
  await pg.exec(FIXTURE)
})

it("aggregates sessions, visitors, tracked revenue, products and zero-result search counts", async () => {
  const r = await readAnalytics(db, q())
  expect(r.overview?.totals).toMatchObject({
    visitors: 4,
    sessions: 4,
    buyers: 3,
    purchases: 3,
    new_visitors: 3,
    returning_visitors: 1,
    zero_searches: 1,
    conversion_rate: 75,
  })
  expect(r.overview?.money).toEqual([{ currency: "USD", revenue: 30.75, orders: 3, aov: 10.25 }])
  expect(r.overview?.funnel.map((f) => f.visitors)).toEqual([3, 3, 3, 3, 3, 3])
  expect(r.overview?.products).toEqual([{ product_id: "p1", title: "TEST product", views: 3, added: 6, bought: 6 }])
  expect(r.overview?.breakdowns.find((r) => r.dimension === "source")).toMatchObject({
    label: "test-source",
    sessions: 3,
    visitors: 3,
    purchases: 3,
  })
})

it("requires observed steps in order in the same session, including a valid later retry", async () => {
  await pg.exec(`update visitor_event set occurred_at='2026-12-01T09:00:00Z' where id='a-2';
    update visitor_event set session_id='other-session' where id='b-4';
    insert into visitor_event(id,visitor_id,session_id,type,occurred_at) values ('retry','a','session-a','add_to_cart','2026-12-01T10:02:00Z');`)
  const r = await readAnalytics(db, q())
  expect(r.overview?.funnel.map((f) => f.visitors)).toEqual([3, 3, 3, 2, 2, 2])
})

it("does not count deleted subjects/events or purchases outside the selected period", async () => {
  await pg.exec(`update visitor set deleted_at=now() where id='b';
    update visitor_event set deleted_at=now() where id='pc';
    update visitor_event set occurred_at='2026-12-02T10:00:00Z' where id='pa';`)
  const r = await readAnalytics(db, q())
  expect(r.overview?.totals).toMatchObject({ visitors: 3, purchases: 0, buyers: 0 })
  expect(r.overview?.money).toEqual([])
})

it("uses latest shared device location even before the range and without an IP, suppressing narrow cohorts", async () => {
  const r = await readAnalytics(db, q({ view: "visitors" }))
  expect(r.map?.bins).toEqual([{ x: -1183, y: 340, count: 3, value: 3 }])
  expect(r.map?.sources).toEqual({ device: 3, ip: 0 })
  const narrow = await readAnalytics(db, q({ view: "visitors", device: "mobile" }))
  expect(narrow.map?.bins).toEqual([])
  expect(JSON.stringify(narrow)).not.toContain("34.052")
  expect(narrow.map?.sources).toEqual({ device: 0, ip: 0 })
})

it("does not use a VPN/proxy location, and a valid device point still overrides it", async () => {
  await pg.exec(`update visitor_event set ip_key='test-network';
    insert into ip_info(id,ip_key,status,latitude,longitude,is_vpn) values ('ip-test','test-network','done',40,-70,true);
    delete from visitor_event where type='device_location';`)
  expect((await readAnalytics(db, q({ view: "visitors" }))).map?.bins).toEqual([])
  await pg.exec(`insert into visitor_event(id,visitor_id,type,occurred_at,latitude,longitude)
    select 'device-'||id,id,'device_location','2026-11-01T10:00:00Z',34.05,-118.24 from visitor;`)
  expect((await readAnalytics(db, q({ view: "visitors" }))).map?.bins[0].count).toBe(4)
})

it("maps placed orders by offline ZIP, excludes canceled/draft/deleted rows, and weights in one currency", async () => {
  const r = await readAnalytics(db, q({ view: "orders", weight: "revenue" }))
  expect(r.map?.bins).toHaveLength(1)
  expect(r.map?.bins[0]).toMatchObject({ count: 3, value: 30.75 })
  expect(JSON.stringify(r)).not.toMatch(/90012|ad1|o1|postal_code/)
  await pg.exec(`update "order" set is_draft_order=true where id='o1'`)
  expect((await readAnalytics(db, q({ view: "orders" }))).map?.bins).toEqual([])
})

it("explores only aggregate typed parameters, with exact bound filters", async () => {
  const r = await readAnalytics(db, q({ view: "explorer", event: "scroll_depth", param: "pct", value: "50" }))
  expect(r.explorer?.rows).toEqual([{ event: "scroll_depth", params: { pct: 50 }, events: 1, visitors: 1 }])
  expect(r.explorer?.has_more).toBe(false)
  expect(JSON.stringify(r)).not.toMatch(/session-a|visitor_id|ip_key|latitude/)
})

it("keeps empty conversion and comparison rates unknown", async () => {
  const r = await readAnalytics(db, q({ from: "2026-01-01", to: "2026-01-01", compare: "previous" }))
  expect(r.overview?.totals.conversion_rate).toBeNull()
  expect(r.previous?.totals.visitors).toBe(0)
})

it("inherits visitors.view for every analytics format", () => {
  const policy = matchRoute("GET", "/admin/visitors/stats/analytics")
  expect(policy.permission).toBe("visitors.view")
  for (const role of ROLES) expect(roleCan(role, "visitors.view")).toBe(["owner", "manager"].includes(role))
})

it("does not expose a tiny location-source split by subtracting from the released total", async () => {
  await pg.exec(`delete from visitor_event where id in ('loc-b','loc-c');
    update visitor_event set ip_key='test-ip';
    insert into ip_info(id,ip_key,status,latitude,longitude,is_vpn,is_proxy) values ('ip-test','test-ip','done',34.05,-118.24,false,false);`)
  const report = await readAnalytics(db, q({ view: "visitors" }))
  expect(report.map?.bins[0].count).toBe(4)
  expect(report.map?.sources).toEqual({ device: null, ip: null })
})

it("separates currencies in revenue and AOV", async () => {
  await pg.exec(`update visitor_event set currency_code='EUR',value=20 where id='pb'`)
  const report = await readAnalytics(db, q())
  expect(report.overview?.money).toEqual([
    { currency: "EUR", revenue: 20, orders: 1, aov: 20 },
    { currency: "USD", revenue: 20.5, orders: 2, aov: 10.25 },
  ])
})

it("deduplicates repeated landings and scopes reused session ids to their visitor", async () => {
  await pg.exec(`update visitor_event set session_id='reused-session';
    insert into visitor_event(id,visitor_id,session_id,type,occurred_at,landing,utm_source) values
    ('repeat-landing','a','reused-session','page_view','2026-12-01T11:00:00Z',true,'later-source');`)
  const report = await readAnalytics(db, q())
  expect(report.overview?.totals.sessions).toBe(4)
  expect(report.overview?.breakdowns.filter((r) => r.dimension === "source")).toEqual([
    { dimension: "source", label: "test-source", sessions: 3, visitors: 3, purchases: 3 },
    { dimension: "source", label: "unknown", sessions: 1, visitors: 1, purchases: 0 },
  ])
})

it("shows screened zero-result terms from existing demand counters without source identifiers", async () => {
  await pg.exec(`insert into search_demand(id,day,query,searches,zero_result,source_hashes) values
    ('s1','2026-12-01','rosin',8,5,array['test-source-a','test-source-b']),
    ('s2','2026-12-01','gummies',3,3,array['test-source-a']),
    ('s3','2026-12-01','test@example.com',10,10,array['test-source-a','test-source-b']),
    ('s4','2026-11-01','flower',9,9,array['test-source-a','test-source-b']);`)
  const report = await readAnalytics(db, q())
  expect(report.overview?.search_terms).toEqual([{ term: "rosin", zero_results: 5 }])
  expect(JSON.stringify(report)).not.toMatch(/test-source-a|test@example.com/)
})

it("keeps each privacy signal's numerator inside its own known denominator", async () => {
  await pg.exec(`update visitor_event set ip_key='test-ip';
    insert into ip_info(id,ip_key,status,is_vpn,is_proxy) values ('ip-test','test-ip','done',true,null);`)
  const report = await readAnalytics(db, q())
  expect(report.overview?.network).toMatchObject({ vpn: 4, vpn_known: 4, proxy: 0, proxy_known: 0 })
})

it("uses the latest nonempty IP without treating IP-less visitors as known", async () => {
  await pg.exec(`update visitor_event set ip_key='test-ip';
    update visitor_event set ip_key=null where type='purchase';
    insert into ip_info(id,ip_key,status,is_vpn,is_proxy) values ('ip-test','test-ip','done',true,false);`)
  const report = await readAnalytics(db, q())
  // The fourth fixture visitor has only a purchase, so removing its key leaves no known IP.
  expect(report.overview?.network).toMatchObject({ visitors: 4, vpn: 3, vpn_known: 3 })
})

it("keeps the top viewed, added and bought products even when other activity dominates", async () => {
  await pg.exec(`insert into product(id,title) select 'extra-'||n,'TEST extra product' from generate_series(1,26) n;
    insert into visitor_event(id,visitor_id,session_id,type,occurred_at,product_id,quantity)
    select 'add-extra-'||n,'a','session-a','add_to_cart','2026-12-01T11:00:00Z','extra-'||n,99 from generate_series(1,26) n;`)
  const report = await readAnalytics(db, q())
  expect(report.overview?.products.find((p) => p.product_id === "p1")).toMatchObject({ views: 3, bought: 6 })
})
