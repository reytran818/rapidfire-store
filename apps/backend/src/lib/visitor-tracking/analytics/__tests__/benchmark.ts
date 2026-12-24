/** Synthetic-only, rollback-only PostgreSQL benchmark. Run through lane-heavy from apps/backend. */
import { readFileSync } from "node:fs"
import { performance } from "node:perf_hooks"
import { parse } from "dotenv"
import { Client } from "pg"
import { fixtureSchema } from "./database-fixture"
import { Migration20261204120000 } from "../../../../modules/visitor-tracking/migrations/Migration20261204120000"
import { readAnalytics } from "../read"
import { parseAnalyticsQuery } from "../range"
import { OVERVIEW_SQL } from "../queries"
import type { Db } from "../../../search/db"

async function main() {
  const config = parse(readFileSync(".env"))
  const url = new URL(config.DATABASE_URL)
  if (!["127.0.0.1", "localhost"].includes(url.hostname) || url.pathname !== "/rl_analytics_dashboard")
    throw new Error("Use the analytics lane database")
  const client = new Client({ connectionString: config.DATABASE_URL })
  await client.connect()
  try {
    await client.query("begin")
    await client.query("create schema analytics_benchmark_test")
    await client.query("set local search_path=analytics_benchmark_test,pg_catalog")
    await client.query("set local statement_timeout='120s'")
    await client.query("set local work_mem='32MB'")
    await client.query(await fixtureSchema())
    const migration = new Migration20261204120000({} as never, {} as never)
    await migration.up()
    for (const sql of migration.getQueries()) await client.query(String(sql))
    const started = performance.now()
    await client.query(`
      insert into visitor(id,first_seen_at,last_seen_at,session_count,device_type,browser,os)
      select 'test-'||n,'2025-11-01T10:00:00Z'::timestamptz+(n%395)*interval '1 day',
        '2025-11-01T10:00:00Z'::timestamptz+(n%395)*interval '1 day',1,
        case when n%3=0 then 'desktop' else 'mobile' end,'TEST browser','TEST OS' from generate_series(1,100000) n;
      insert into order_address(id,postal_code,country_code) values ('test-address','90012','us');
      insert into "order"(id,created_at,status,shipping_address_id)
      select 'test-order-'||n,'2025-11-01T10:00:00Z'::timestamptz+(n%395)*interval '1 day',
        case when n%30=0 then 'canceled' else 'pending' end,'test-address' from generate_series(1,100000) n;
      insert into order_summary(id,order_id,version,totals) select id,id,1,'{"original_order_total":10.25}'::jsonb from "order";
      insert into product(id,title) values ('test-product','TEST product');
      insert into order_line_item(id,product_id) values ('test-line','test-product');
      insert into order_item(id,order_id,item_id,version,quantity) select id,id,'test-line',1,2 from "order";
      insert into visitor_event(id,visitor_id,session_id,type,occurred_at,landing,utm_source,utm_medium,utm_campaign,path,
        product_id,order_id,quantity,value,currency_code,detail,params,latitude,longitude)
      select 'test-event-'||n,'test-'||((n-1)/10+1),'test-session-'||((n-1)/10+1),
        (array['page_view','product_view','add_to_cart','begin_checkout','add_shipping_info','add_payment_info','purchase','search','scroll_depth','device_location'])[((n-1)%10)+1],
        '2025-11-01T10:00:00Z'::timestamptz+(((n-1)/10+1)%395)*interval '1 day'+((n-1)%10)*interval '1 minute',
        (n-1)%10=0,'test-source','test-medium','test-campaign','/us/store','test-product',
        case when (n-1)%10=6 then 'test-order-'||((n-1)/10+1) end,2,10.25,'USD','0',
        case when (n-1)%10=8 then '{"pct":50}'::jsonb end,
        case when (n-1)%10=9 then 34.05+(((n-1)/10)%20)*0.1 end,
        case when (n-1)%10=9 then -118.24+(((n-1)/10)%20)*0.1 end
      from generate_series(1,1000000) n;
      analyze visitor_event; analyze visitor; analyze "order"; analyze order_summary; analyze order_item;
    `)
    console.log(JSON.stringify({ seeded_events: 1000000, seed_ms: Math.round(performance.now() - started) }))
    const db: Db = {
      raw: async (sql, bindings = []) => {
        let n = 0
        return client.query(
          sql.replace(/\?/g, () => `$${++n}`),
          [...bindings]
        )
      },
    }
    if (process.argv.includes("--plan")) {
      const q = parseAnalyticsQuery({ from: "2025-11-30", to: "2026-11-30", compare: "none" })
      const plan = (await db.raw(`explain (analyze, buffers, format json) ${OVERVIEW_SQL}`, [
        q.current.start,
        q.current.end,
        q.current.end,
        q.current.start,
        q.current.start,
      ])) as { rows: Record<string, any>[] }
      const root = plan.rows[0]["QUERY PLAN"][0]
      const walk = (node: any, depth = 0) => {
        if (node["Actual Total Time"] > 100)
          console.log(
            JSON.stringify({
              depth,
              node: node["Node Type"],
              subplan: node["Subplan Name"],
              rows: node["Actual Rows"],
              loops: node["Actual Loops"],
              ms: node["Actual Total Time"],
              temp: node["Temp Written Blocks"],
            })
          )
        for (const child of node.Plans ?? []) walk(child, depth + 1)
      }
      walk(root.Plan)
      console.log(
        JSON.stringify({ planning_ms: root["Planning Time"], execution_ms: root["Execution Time"], jit: root.JIT })
      )
      return
    }
    for (const days of [1, 30, 366]) {
      const to = "2026-11-30",
        from = new Date(Date.parse(to) - (days - 1) * 86400000).toISOString().slice(0, 10)
      const q = parseAnalyticsQuery({ from, to, compare: "none" })
      for (const view of ["overview", "visitors", "orders", "explorer"] as const) {
        const start = performance.now()
        const result = await readAnalytics(db, { ...q, view })
        console.log(
          JSON.stringify({
            days,
            view,
            ms: Math.round(performance.now() - start),
            response_bytes: Buffer.byteLength(JSON.stringify(result)),
          })
        )
      }
      // Plan structure only: no bound values, events or locations are written to the output.
      const plan = (await db.raw(`explain (format json) ${OVERVIEW_SQL}`, [
        q.current.start,
        q.current.end,
        q.current.end,
        q.current.start,
        q.current.start,
      ])) as { rows: Record<string, any>[] }
      const scans: Record<string, unknown>[] = []
      const walk = (node: any) => {
        if (node["Relation Name"] === "visitor_event")
          scans.push({ type: node["Node Type"], index: node["Index Name"] ?? null, rows: node["Plan Rows"] })
        for (const p of node.Plans ?? []) walk(p)
      }
      walk(plan.rows[0]["QUERY PLAN"][0].Plan)
      console.log(JSON.stringify({ days, event_scans: scans }))
    }
  } finally {
    await client.query("rollback")
    await client.end()
    console.log("Synthetic benchmark rolled back; no test rows or schema retained")
  }
}
main().catch((error) => {
  console.error("Analytics benchmark failed", typeof error?.code === "string" ? error.code : "unexpected")
  process.exitCode = 1
})
