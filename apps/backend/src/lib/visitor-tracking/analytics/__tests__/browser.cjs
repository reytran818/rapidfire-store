/* Synthetic-only admin proof. Invoked by admin-proof.cjs against its disposable integration database. */
const fs = require("node:fs")
const path = require("node:path")
const crypto = require("node:crypto")
const { Client } = require("pg")
const { chromium } = require("playwright")
const scrypt = require("scrypt-kdf")
const assert = require("node:assert/strict")

// Match lane-dev's admin SDK origin so session cookies and CORS stay same-origin.
const base = "http://localhost:12120"
const prefix = "analytics_test_"
const url = new URL(process.env.DATABASE_URL)
if (
  !["localhost", "127.0.0.1"].includes(url.hostname) ||
  url.pathname !== "/rf_itest_analytics_dashboard_admin"
)
  throw Error("Wrong lane database")
if (!process.argv[2]) throw Error("Pass the lane output directory as the first argument")
const out = path.resolve(process.argv[2])
const db = new Client({ connectionString: url.toString() })
const password = crypto.randomBytes(24).toString("base64url")
const email = "analytics-test@example.com"
const summary = { captures: [], api: [], errors: [] }
let browser,
  context,
  page,
  seeded = false

async function seed() {
  const counts = (
    await db.query(`select (select count(*) from customer)::int as customers,
    (select count(*) from "order")::int as orders,(select count(*) from visitor)::int as visitors,(select count(*) from "user")::int as staff`)
  ).rows[0]
  assert.deepEqual(
    counts,
    { customers: 0, orders: 0, visitors: 0, staff: 0 },
    "Needs an empty catalog-only lane database",
  )
  const hash = (await scrypt.kdf(password, { logN: 15, r: 8, p: 1 })).toString("base64")
  await db.query("begin")
  try {
    await db.query(
      `insert into "user"(id,email,first_name,last_name) values ($1,$2,'TEST','analytics');
    `,
      [prefix + "user", email],
    )
    await db.query(`insert into auth_identity(id,app_metadata) values ($1,$2::jsonb)`, [
      prefix + "auth",
      JSON.stringify({ user_id: prefix + "user" }),
    ])
    await db.query(
      `insert into provider_identity(id,entity_id,provider,auth_identity_id,provider_metadata) values ($1,$2,'emailpass',$3,$4::jsonb)`,
      [prefix + "provider", email, prefix + "auth", JSON.stringify({ password: hash })],
    )
    await db.query(`insert into staff_role_assignment(id,user_id,role) values ($1,$2,'owner')`, [
      prefix + "role",
      prefix + "user",
    ])
    // Preserve a second bound owner while checking demotions of the login account.
    await db.query(`insert into "user"(id,email) values ($1,'analytics-anchor@example.com')`, [
      prefix + "anchor",
    ])
    await db.query(`insert into auth_identity(id,app_metadata) values ($1,$2::jsonb)`, [
      prefix + "anchor_auth",
      JSON.stringify({ user_id: prefix + "anchor" }),
    ])
    await db.query(`insert into staff_role_assignment(id,user_id,role) values ($1,$2,'owner')`, [
      prefix + "anchor_role",
      prefix + "anchor",
    ])
    await db.query(`
      insert into visitor(id,first_seen_at,last_seen_at,session_count,device_type,browser,os,country,region,city)
      select '${prefix}'||n,now()-(case when n%3=0 then 60 else n%14 end)*interval '1 day',now()-(n%14)*interval '1 day',
        case when n%3=0 then 2 else 1 end,case when n%3=0 then 'desktop' else 'mobile' end,
        case when n%2=0 then 'Chrome' else 'Safari' end,case when n%3=0 then 'Windows' else 'iOS' end,'US','TEST region','TEST city'
      from generate_series(1,120) n;
      insert into ip_info(id,ip_key,status,latitude,longitude,country,region,city,asn,carrier_name,is_vpn,is_proxy,is_tor,is_hosting,is_relay)
      select '${prefix}ip_'||n,'${prefix}network_'||n,'done',
        (array[34.05,37.77,40.71])[n],(array[-118.24,-122.42,-74.01])[n],'US','TEST region','TEST city','TEST ASN','TEST carrier',false,false,false,false,false
      from generate_series(1,3) n;
      insert into order_address(id,postal_code,country_code) values
        ('${prefix}addr_1','90012','us'),('${prefix}addr_2','94102','us'),('${prefix}addr_3','10001','us');
      insert into "order"(id,display_id,currency_code,status,created_at,shipping_address_id)
      select '${prefix}order_'||n,n,'usd',case when n%12=0 then 'canceled'::order_status_enum else 'pending'::order_status_enum end,
        now()-(n%14)*interval '1 day','${prefix}addr_'||(n%3+1) from generate_series(1,72) n;
      insert into order_summary(id,order_id,version,totals)
      select id,id,1,'{"original_order_total":10.25}'::jsonb from "order" where id like '${prefix}%';
      insert into product(id,title,handle,status) values ('${prefix}product','TEST analytics product','test-analytics-product','published');
      insert into order_line_item(id,title,product_id,unit_price,raw_unit_price)
      select '${prefix}line','TEST analytics item',(select id from product where deleted_at is null order by id limit 1),10.25,'{"value":"10.25","precision":20}'::jsonb;
      insert into order_item(id,order_id,item_id,version,quantity,raw_quantity,fulfilled_quantity,shipped_quantity,
        return_requested_quantity,return_received_quantity,return_dismissed_quantity,written_off_quantity)
      select id,id,'${prefix}line',1,1,'{"value":"1","precision":20}'::jsonb,0,0,0,0,0,0 from "order" where id like '${prefix}%';
      insert into visitor_event(id,visitor_id,session_id,type,occurred_at,landing,utm_source,utm_medium,utm_campaign,path,
        product_id,order_id,quantity,value,currency_code,ip_key,country,region,city)
      select '${prefix}event_'||n||'_'||step,'${prefix}'||n,'${prefix}session_'||n,
        (array['page_view','product_view','add_to_cart','begin_checkout','add_shipping_info','add_payment_info','purchase'])[step+1],
        now()-(n%14)*interval '1 day'+step*interval '1 second',step=0,
        case when n%2=0 then 'TEST newsletter' else 'TEST direct' end,'TEST medium','TEST campaign','/us/store',
        case when step in (1,2) then (select id from product where deleted_at is null order by id limit 1) end,
        case when step=6 then '${prefix}order_'||n end,1,10.25,'USD','${prefix}network_'||(n%3+1),'US','TEST region','TEST city'
      from generate_series(1,120) n cross join generate_series(0,6) step where step<=case when n<=72 then 6 when n<=100 then 3 else 1 end;
      insert into visitor_event(id,visitor_id,type,occurred_at,latitude,longitude)
      select '${prefix}location_'||n,'${prefix}'||n,'device_location',now()-interval '45 days',
        (array[34.05,37.77,40.71])[n%3+1],(array[-118.24,-122.42,-74.01])[n%3+1] from generate_series(1,60) n;
      insert into visitor_event(id,visitor_id,session_id,type,occurred_at,params,detail)
      select '${prefix}search_'||n,'${prefix}'||n,'${prefix}session_'||n,'search',now()-interval '1 day',null,'0' from generate_series(1,20) n;
      insert into visitor_event(id,visitor_id,session_id,type,occurred_at,params)
      select '${prefix}scroll_'||n,'${prefix}'||n,'${prefix}session_'||n,'scroll_depth',now()-interval '1 day','{"pct":50}'::jsonb from generate_series(1,30) n;
      insert into search_demand(id,day,query,searches,zero_result,source_hashes) values
      ('${prefix}demand',to_char(now() at time zone 'America/Los_Angeles','YYYY-MM-DD'),'rosin',20,20,array['TEST-source-a','TEST-source-b']);
    `)
    await db.query("commit")
    seeded = true
  } catch (e) {
    await db.query("rollback")
    throw e
  }
}
async function cleanup() {
  // The runner drops the entire isolated database, including audit rows and owner guards.
  // Never weaken the last-owner constraint to delete a fixture account.
  summary.seeded = seeded
}
async function capture(page, name, theme) {
  await page.evaluate((theme) => {
    localStorage.setItem("medusa_admin_theme", theme)
    document.documentElement.classList.remove("light", "dark")
    document.documentElement.classList.add(theme)
    document.documentElement.style.colorScheme = theme
  }, theme)
  await page.emulateMedia({ colorScheme: theme })
  await page.waitForTimeout(400)
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") })
  const { violations, featureViolations } = await page.evaluate(async () => {
    const options = {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    }
    const compact = (result) =>
      result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))
    return {
      violations: compact(await axe.run(document, options)),
      featureViolations: compact(await axe.run("[data-analytics-root]", options)),
    }
  })
  await page.screenshot({ path: path.join(out, "shots", `${name}-1440-${theme}.png`), fullPage: true })
  if (name.includes("map") || name === "order-revenue") {
    await page
      .locator('[data-analytics-root] svg[role="img"]')
      .evaluate((node) => node.scrollIntoView({ block: "center" }))
    await page.screenshot({ path: path.join(out, "shots", `${name}-detail-1440-${theme}.png`) })
  }
  summary.captures.push({ name, theme, width: 1440, violations, featureViolations })
  console.log(
    JSON.stringify({ capture: name, theme, axe: violations.length, featureAxe: featureViolations.length }),
  )
}
async function main() {
  await db.connect()
  try {
    await seed()
    browser = await chromium.connectOverCDP("http://127.0.0.1:12122")
    context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    const auth = await context.request.post(base + "/auth/user/emailpass", { data: { email, password } })
    assert.equal(auth.status(), 200, "TEST login failed")
    const { token } = await auth.json()
    const session = await context.request.post(base + "/auth/session", {
      headers: { Authorization: `Bearer ${token}` },
    })
    assert.equal(session.status(), 200, "TEST session failed")
    await context.addCookies((await context.request.storageState()).cookies)
    // Support JWT-configured SDKs too; the lane's session SDK and extension fetches use the cookie.
    await context.addInitScript((token) => localStorage.setItem("medusa_auth_token", token), token)
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date())
    const from = new Date(Date.parse(today) - 29 * 86400000).toISOString().slice(0, 10)
    for (const role of ["owner", "manager", "legacy_full", "support", "accountant"]) {
      await db.query(`update staff_role_assignment set role=$1 where id=$2`, [role, prefix + "role"])
      await new Promise((resolve) => setTimeout(resolve, 5100))
      for (const format of ["json", "csv"]) {
        summary.stage = `API ${role} ${format}`
        const response = await context.request.get(
          `${base}/admin/visitors/stats/analytics?from=${from}&to=${today}&format=${format}`,
        )
        const expected = ["owner", "manager"].includes(role) ? 200 : 403
        assert.equal(response.status(), expected, `Role ${role} ${format}`)
        if (expected === 200 && format === "json") {
          const data = await response.json()
          assert.equal(data.overview.totals.visitors, 120)
          assert.equal(data.overview.network.known, 120)
          assert.equal(data.overview.money[0].revenue, 676.5)
        }
        summary.api.push({ role, format, status: response.status() })
        console.log(JSON.stringify({ role, format, status: response.status() }))
      }
    }
    await db.query(`update staff_role_assignment set role='owner' where id=$1`, [prefix + "role"])
    await new Promise((resolve) => setTimeout(resolve, 5100))
    page = await context.newPage()
    page.setDefaultNavigationTimeout(600000)
    page.setDefaultTimeout(120000)
    // Never send requests to any third-party service during the admin check.
    await context.route("**/*", (route) => {
      const u = new URL(route.request().url())
      if (u.protocol === "data:" || (["localhost", "127.0.0.1"].includes(u.hostname) && u.port === "12120"))
        return route.continue()
      return route.abort()
    })
    page.on("pageerror", () => summary.errors.push("Browser runtime error"))
    page.on("console", (message) => {
      if (message.type() !== "error") return
      // The core shell can probe its session before the login form is submitted.
      if (summary.stage === "Load dashboard" && message.text().includes("401 (Unauthorized)")) return
      summary.errors.push("Browser console error")
    })
    page.on("response", (r) => {
      if (r.url().includes("/admin/visitors/stats/analytics") && r.status() >= 400)
        summary.errors.push(`Analytics HTTP ${r.status()}`)
    })
    summary.stage = "Open visitors"
    console.log("Opening the synthetic admin dashboard")
    await page.goto(base + "/app/visitors", { waitUntil: "commit" })
    summary.stage = "Load dashboard"
    console.log("Waiting for the admin bundle and dashboard")
    const login = await Promise.race([
      page
        .getByRole("heading", { name: "Checkout funnel", exact: true })
        .waitFor({ timeout: 600000 })
        .then(() => false),
      page
        .locator('input[name="email"]')
        .waitFor({ timeout: 600000 })
        .then(() => true),
    ])
    if (login) {
      console.log("Signing in through the core admin form")
      await page.locator('input[name="email"]').fill(email)
      await page.locator('input[name="password"]').fill(password)
      await page.getByRole("button", { name: "Continue with email", exact: true }).click()
    }
    await page.getByRole("heading", { name: "Checkout funnel", exact: true }).waitFor({ timeout: 600000 })
    const reportAfter = async (action, match) => {
      const [response] = await Promise.all([
        page.waitForResponse(
          (r) => r.url().includes("/admin/visitors/stats/analytics") && match(new URL(r.url()).searchParams),
        ),
        action(),
      ])
      assert.equal(response.status(), 200, "Filtered analytics request")
      return response.json()
    }
    for (const [tab, name] of [
      ["Dashboard", "dashboard"],
      ["Visitor heatmap", "visitor-map"],
      ["Order heatmap", "order-map"],
      ["Event explorer", "event-explorer"],
      ["Visitor records", "visitor-records"],
    ]) {
      summary.stage = name
      await page.getByRole("tab", { name: tab, exact: true }).click()
      await page.waitForFunction(
        () =>
          !document.body.innerText.includes("Loading analytics...") &&
          !document.body.innerText.includes("Loading visitor records...") &&
          !document.body.innerText.includes("Checking IP enrichment status...") &&
          !document.body.innerText.includes("Loading offline map..."),
      )
      for (const theme of ["light", "dark"]) await capture(page, name, theme)
      if (name === "visitor-map") {
        await page.getByRole("combobox", { name: /^Zoom to cell/ }).selectOption({ index: 1 })
        for (const theme of ["light", "dark"]) await capture(page, "visitor-map-city", theme)
        await reportAfter(
          () => page.getByRole("combobox", { name: /^Device/ }).selectOption("desktop"),
          (p) => p.get("device") === "desktop",
        )
        const filtered = await reportAfter(
          () => page.getByRole("combobox", { name: /^Visitors/ }).selectOption("purchase"),
          (p) => p.get("cohort") === "purchase",
        )
        assert.equal(
          filtered.map.bins.reduce((n, b) => n + b.count, 0),
          18,
        )
      }
      if (name === "order-map") {
        const revenue = await reportAfter(
          () => page.getByRole("combobox", { name: /^Weight/ }).selectOption("revenue"),
          (p) => p.get("weight") === "revenue",
        )
        assert.equal(
          revenue.map.bins.reduce((n, b) => n + b.value, 0),
          676.5,
        )
        for (const theme of ["light", "dark"]) await capture(page, "order-revenue", theme)
      }
      if (name === "event-explorer") {
        await page.getByRole("combobox", { name: /^Event/ }).selectOption("scroll_depth")
        await page.getByLabel("Parameter", { exact: true }).fill("pct")
        await page.getByLabel("Equals", { exact: true }).fill("50")
        const filtered = await reportAfter(
          () => page.getByRole("button", { name: "Apply event filters" }).click(),
          (p) => p.get("event") === "scroll_depth",
        )
        assert.deepEqual(filtered.explorer.rows, [
          { event: "scroll_depth", params: { pct: 50 }, events: 30, visitors: 30 },
        ])
        for (const theme of ["light", "dark"]) await capture(page, "event-filtered", theme)
      }
    }
    await page.getByRole("tab", { name: "Dashboard", exact: true }).click()
    await page.getByRole("combobox", { name: /^Compare/ }).selectOption("custom")
    await page
      .getByLabel("Compare from", { exact: true })
      .fill(await page.getByLabel("From", { exact: true }).inputValue())
    await page
      .getByLabel("Compare through", { exact: true })
      .fill(await page.getByLabel("Through", { exact: true }).inputValue())
    const compared = await reportAfter(
      () => page.getByRole("button", { name: "Apply dates" }).click(),
      (p) => p.get("compare") === "custom",
    )
    assert.deepEqual(compared.overview.totals, compared.previous.totals)
    for (const theme of ["light", "dark"]) await capture(page, "dashboard-custom", theme)
    summary.stage = "Insights"
    await page.goto(base + "/app/insights", { waitUntil: "commit" })
    await page.getByRole("heading", { name: "Visitor and order analytics" }).waitFor()
    for (const theme of ["light", "dark"]) await capture(page, "insights", theme)
    summary.stage = "Verify results"
    assert.equal(summary.errors.length, 0, "Browser errors")
    assert.equal(
      summary.captures.reduce((n, c) => n + c.featureViolations.length, 0),
      0,
      "Feature accessibility violations",
    )
    assert.equal(
      summary.captures.reduce((n, c) => n + c.violations.length, 0),
      0,
      "Accessibility violations",
    )
  } catch (error) {
    summary.failure = { stage: summary.stage, kind: error.code ?? error.name }
    if (page) {
      try {
        await page.screenshot({ path: path.join(out, "shots", "admin-proof-failure.png"), timeout: 10000 })
      } catch {}
    }
    throw error
  } finally {
    try {
      if (context) await context.close()
      if (browser) await browser.close()
    } finally {
      try {
        await cleanup()
      } finally {
        await db.end()
        fs.writeFileSync(path.join(out, "browser-results.json"), JSON.stringify(summary, null, 2))
      }
    }
  }
}
main().catch((e) => {
  console.error(
    "Admin proof failed",
    e.code ?? e.name,
    e.message?.match(/permission denied for (?:sequence|table) [a-z_]+/)?.[0] ?? "",
  )
  process.exitCode = 1
})
