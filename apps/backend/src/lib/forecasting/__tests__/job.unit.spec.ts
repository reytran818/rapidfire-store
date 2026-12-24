import buildForecastJob, { config as forecastJobConfig } from "../../../jobs/build-forecast"
import weeklyBuyingBriefJob, { config as briefJobConfig } from "../../../jobs/weekly-buying-brief"
import { KEEP_ITEM_RUNS } from "../config"
import { runForecast } from "../run"
import { isBriefWindow } from "../brief"
import { isBuildWindow } from "../schedule"
import { latestRun, runItems } from "../store"
import { fakeForecastingService } from "./fake-service"
import { cart, historyStarter, inventory, NOW, order, poolProduct, product, WAREHOUSE } from "./fixtures"

// The fixture store: a shared pool that sells, an ordinary item about to run
// out, a never-sold item (dead stock) and a draft product.
function fixture() {
  const orders = [historyStarter(90)]
  for (let d = 2; d < 80; d += 3) orders.push(order([{ variant: "P_s2", product: "P", qty: 1 }], { daysAgo: d, paid: "legacy" }))
  for (let d = 1; d < 40; d++) orders.push(order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: d }))
  orders.push(order([{ variant: "A_v1", product: "A", qty: 50 }], { daysAgo: 3, paid: false, status: "canceled" }))
  return {
    store: [{ id: "store_1", default_sales_channel_id: "sc_1", supported_currencies: [{ currency_code: "usd", is_default: true }] }],
    region: [{ id: "reg_1", currency_code: "usd" }],
    product_category: [{ id: "cat_flower", metadata: { brands: [{ slug: "acme", name: "Acme Farms" }] } }],
    stock_location: [{ id: WAREHOUSE, name: "Rapidfire Warehouse" }, { id: "sloc_other", name: "European Warehouse" }],
    product: [poolProduct("P"), product("A"), product("D"), product("X", { status: "draft" })],
    inventory_item: [inventory("P_pool", 30, 2, 0, "p-pool"), inventory("A_item", 4), inventory("D_item", 12), inventory("X_item", 3)],
    order: orders,
    cart: [cart("c1", [{ variant: "A_v1", qty: 2 }], 30)],
  } as Record<string, unknown[]>
}

function fakeContainer(data = fixture(), options: { failEmails?: { on: boolean } } = {}) {
  const fake = fakeForecastingService()
  const graph = jest.fn(async (args: { entity: string; pagination?: { skip?: number; take?: number } }) => {
    const rows = data[args.entity] ?? []
    const skip = args.pagination?.skip ?? 0
    const take = args.pagination?.take ?? rows.length
    return { data: rows.slice(skip, skip + take) }
  })
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const notifications: Record<string, unknown>[] = []
  const container = {
    resolve: (key: string) => {
      if (key === "query") return { graph }
      if (key === "logger") return logger
      if (key === "forecasting") return fake.service
      if (key === "emailLifecycle") return { listEmailSuppressions: async () => [] }
      if (key === "locking") return { execute: async (_key: string, job: () => Promise<unknown>) => job() }
      if (key === "staff") return { listStaffFlags: async () => [] }
      if (key === "loyalty") return { listLoyaltyAccounts: async () => [] }
      if (key === "notification") {
        return {
          createNotifications: async (n: Record<string, unknown>) => {
            if (options.failEmails?.on) throw new Error("smtp down")
            notifications.push(n)
            return [{ id: `noti_${notifications.length}` }]
          },
        }
      }
      throw new Error(`unexpected ${key}`)
    },
  }
  // Typed like Medusa's container: resolve<T>(key) => T.
  return { container: container as unknown as { resolve<T = unknown>(key: string): T }, fake, graph, logger, notifications }
}

describe("build-forecast job", () => {
  afterEach(() => jest.useRealTimers())

  // Monday 2026-10-12 04:30 in Los Angeles (PDT, UTC-7).
  const NIGHTLY = Date.parse("2026-10-12T11:30:00Z")

  it("wakes every 15 minutes and acts from 04:30 America/Los_Angeles, DST-safe and independent of the server time zone", () => {
    expect(forecastJobConfig).toEqual({ name: "build-forecast", schedule: "*/15 * * * *" })
    const t = (iso: string) => isBuildWindow(Date.parse(iso))
    expect(t("2026-10-12T11:29:00Z")).toBe(false) // 04:29 PDT
    expect(t("2026-10-12T11:30:00Z")).toBe(true) // 04:30 PDT
    expect(t("2026-10-12T11:59:00Z")).toBe(true)
    expect(t("2026-10-12T12:00:00Z")).toBe(false) // 05:00 PDT
    expect(t("2026-12-07T12:30:00Z")).toBe(true) // 04:30 PST
    expect(t("2026-12-07T11:30:00Z")).toBe(false) // 03:30 PST (what a fixed UTC-7 would call 04:30)
    // Romania (server) wall clock is irrelevant: 14:30 there is not the window.
    const tz = process.env.TZ
    for (const zone of ["Europe/Bucharest", "Asia/Kolkata", "Pacific/Auckland", "America/Los_Angeles"]) {
      process.env.TZ = zone
      expect(t("2026-10-12T11:30:00Z")).toBe(true)
      expect(t("2026-10-12T01:30:00Z")).toBe(false)
    }
    if (tz === undefined) delete process.env.TZ
    else process.env.TZ = tz
  })

  it("does nothing outside the window, builds once per Los Angeles day inside it, and retries a failed build", async () => {
    const { container, fake, logger } = fakeContainer()
    await buildForecastJob(container as never, NIGHTLY - 60_000)
    await buildForecastJob(container as never, NIGHTLY + 3 * 3_600_000)
    expect(fake.table("run")).toHaveLength(0)
    // 04:30 builds; the 04:45 wake-up finds tonight's run and does nothing.
    await buildForecastJob(container as never, NIGHTLY)
    await buildForecastJob(container as never, NIGHTLY + 15 * 60_000)
    expect(fake.table("run")).toHaveLength(1)
    expect(fake.table("run")[0].trigger).toBe("nightly")
    expect(logger.error).not.toHaveBeenCalled()

    // A failed 04:30 build is retried at 04:45.
    const second = fakeContainer()
    const create = second.fake.service.createForecastItemRows
    let fail = true
    second.fake.service.createForecastItemRows = async (d) => {
      if (fail) throw new Error("db down")
      return create(d)
    }
    await buildForecastJob(second.container as never, NIGHTLY)
    expect(second.logger.error).toHaveBeenCalledWith(expect.stringContaining("forecast build failed"))
    expect(second.fake.table("run")).toHaveLength(0)
    fail = false
    await buildForecastJob(second.container as never, NIGHTLY + 15 * 60_000)
    expect(second.fake.table("run")).toHaveLength(1)
  })

  it("serialises builds with the locking module: a busy lock skips the nightly build quietly", async () => {
    const { container, fake, logger } = fakeContainer()
    const held = new Set<string>()
    const locking = {
      execute: async (key: string, job: () => Promise<unknown>) => {
        if (held.has(key)) throw new Error("Timed-out acquiring lock.")
        held.add(key)
        try {
          return await job()
        } finally {
          held.delete(key)
        }
      },
    }
    const withLock = { resolve: (k: string) => (k === "locking" ? locking : (container.resolve as (k: string) => unknown)(k)) }
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const slow = { ...locking, execute: async (k: string, j: () => Promise<unknown>) => locking.execute(k, async () => (await gate, j())) }
    const slowScope = { resolve: (k: string) => (k === "locking" ? slow : (container.resolve as (k: string) => unknown)(k)) }
    const first = runForecast(slowScope as never, { trigger: "manual", now: NOW })
    await new Promise((r) => setImmediate(r))
    await expect(runForecast(withLock as never, { trigger: "nightly", now: NOW })).rejects.toThrow("A forecast build is already running")
    await buildForecastJob(withLock as never, NIGHTLY)
    expect(logger.error).not.toHaveBeenCalled()
    release()
    await first
    expect(fake.table("run")).toHaveLength(1)
    // Lock free again: the nightly build goes ahead.
    await buildForecastJob(withLock as never, NIGHTLY)
    expect(fake.table("run")).toHaveLength(2)
  })

  it.each(["staff", "loyalty"])("does not publish forecast or stock observations when %s exclusions fail", async (source) => {
    const { container, fake } = fakeContainer()
    const broken = { resolve: (key: string) => {
      if (key === source) throw new Error("exclusion unavailable")
      return container.resolve(key)
    } }
    await expect(runForecast(broken as never, { trigger: "manual", now: NOW })).rejects.toThrow("exclusion unavailable")
    expect(fake.table("run")).toHaveLength(0)
    expect(fake.table("stock")).toHaveLength(0)
  })

  it("snapshots per-item forecasts and today's stock into the module", async () => {
    const { container, fake } = fakeContainer()
    const outcome = await runForecast(container, { trigger: "nightly", now: NOW })
    const s = outcome.result.summary

    // Published items only (the draft's item is skipped).
    expect(s.items).toBe(3)
    expect(s.history.paid_orders).toBe(26 + 39)
    // A: ~1/day, 4 left, lead time 7 -> reorder now; the unpaid cancelled 50 never counted.
    const items = await runItems(fake.service, outcome.run)
    const a = items.find((i) => i.inventory_item_id === "A_item")!
    expect(a.units_sold).toBe(39)
    expect(a.needs_reorder).toBe(true)
    expect(a.flags).toEqual(expect.arrayContaining(["needs_reorder", "stockout_risk", "low_cover", "lost_demand"]))
    expect(a.abandoned_cart_units).toBe(2)
    // P: pool units (size 2 uses 2 units), available = 30 - 2 reserved.
    const p = items.find((i) => i.inventory_item_id === "P_pool")!
    expect(p.units_sold).toBe(52)
    expect(p.available).toBe(28)
    expect(p.is_pool).toBe(true)
    // D: never sold, 12 on hand.
    expect(items.find((i) => i.inventory_item_id === "D_item")!.flags).toContain("dead_stock")

    expect(s.needs_reorder).toBe(1)
    expect(s.dead_stock).toBe(1)
    expect(s.confidence.low + s.confidence.medium + s.confidence.high).toBe(3)

    // Stored: one run, its items, and one stock row per inventory item for today.
    expect(fake.table("run")).toHaveLength(1)
    expect(fake.table("item")).toHaveLength(3)
    expect(fake.table("stock").map((r) => [r.inventory_item_id, r.day, r.available])).toEqual([
      ["P_pool", "2026-10-11", 28],
      ["A_item", "2026-10-11", 4],
      ["D_item", "2026-10-11", 12],
      ["X_item", "2026-10-11", 3],
    ])
    expect(outcome.stock_rows_written).toBe(4)
  })

  it("re-running the same day overwrites today's stock rows and keeps item rows of the last runs only", async () => {
    const { container, fake } = fakeContainer()
    for (let i = 0; i < KEEP_ITEM_RUNS + 2; i++) {
      await runForecast(container, { trigger: "nightly", now: NOW + i * 60_000 })
    }
    expect(fake.table("run")).toHaveLength(KEEP_ITEM_RUNS + 2)
    expect(fake.table("item")).toHaveLength(3 * KEEP_ITEM_RUNS)
    expect(fake.table("stock")).toHaveLength(4)
    const latest = await latestRun(fake.service)
    expect(new Date(latest!.built_at).getTime()).toBe(NOW + (KEEP_ITEM_RUNS + 1) * 60_000)
  })

  it("the job logs counts only and never throws", async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ["nextTick", "setImmediate", "setTimeout"] })
    const { container, logger } = fakeContainer()
    await buildForecastJob(container as never, NIGHTLY)
    expect(logger.error).not.toHaveBeenCalled()
    const line = logger.info.mock.calls[0][0] as string
    expect(line).toMatch(/^\[forecasting\] run \S+ in \d+ ms: 3 items, 1 to reorder/)
    expect(line).not.toMatch(/@/)

    const broken = {
      resolve: (key: string) => {
        if (key === "logger") return logger
        throw new Error("container broken")
      },
    }
    await expect(buildForecastJob(broken as never, NIGHTLY)).resolves.toBeUndefined()
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("forecast build failed"))
  })
})

describe("weekly-buying-brief job", () => {
  const env = { ...process.env }
  beforeEach(() => {
    process.env.AI_FEATURES = "off"
    process.env.EMAIL_PROVIDER = "local"
    process.env.STAFF_ALERT_EMAILS = "buyer@example.com, owner@example.com"
  })
  afterEach(() => {
    process.env = { ...env }
  })

  // Monday 2026-10-12 08:05 in Los Angeles (PDT, UTC-7).
  const MONDAY_8 = Date.parse("2026-10-12T15:05:00Z")

  it("is Monday from 08:00 Los Angeles time (DST-safe)", () => {
    expect(isBriefWindow(Date.parse("2026-10-12T14:59:00Z"))).toBe(false) // 07:59 PDT
    expect(isBriefWindow(Date.parse("2026-10-12T15:00:00Z"))).toBe(true)
    expect(isBriefWindow(Date.parse("2026-10-13T06:59:00Z"))).toBe(true) // 23:59 PDT Monday
    expect(isBriefWindow(Date.parse("2026-10-13T07:00:00Z"))).toBe(false) // Tuesday 00:00 PDT
    expect(isBriefWindow(Date.parse("2026-12-07T15:00:00Z"))).toBe(false) // 07:00 PST
    expect(isBriefWindow(Date.parse("2026-12-07T16:00:00Z"))).toBe(true) // 08:00 PST
  })

  it("wakes hourly and acts only on Monday from 08:00 Los Angeles time", async () => {
    expect(briefJobConfig.schedule).toBe("5 * * * *")
    const { container, notifications, fake } = fakeContainer()
    await weeklyBuyingBriefJob(container as never, MONDAY_8 - 3_600_000)
    await weeklyBuyingBriefJob(container as never, MONDAY_8 + 24 * 3_600_000)
    expect(notifications).toHaveLength(0)
    expect(fake.table("brief")).toHaveLength(0)
  })

  it("retries later the same Monday when the 08:00 run failed, then stops once emailed", async () => {
    const failEmails = { on: true }
    const { container, notifications, fake, logger } = fakeContainer(fixture(), { failEmails })
    await weeklyBuyingBriefJob(container as never, MONDAY_8)
    expect(notifications).toHaveLength(0)
    expect(fake.table("brief")).toHaveLength(1)
    expect((fake.table("brief")[0].email as { failed: number }).failed).toBe(2)
    // 09:05: still failing -> tried again, still nothing sent.
    await weeklyBuyingBriefJob(container as never, MONDAY_8 + 3_600_000)
    expect(notifications).toHaveLength(0)
    // 10:05: email is back -> sent once to each address.
    failEmails.on = false
    await weeklyBuyingBriefJob(container as never, MONDAY_8 + 2 * 3_600_000)
    expect(notifications).toHaveLength(2)
    // 11:05 and the evening: done, nothing more.
    await weeklyBuyingBriefJob(container as never, MONDAY_8 + 3 * 3_600_000)
    await weeklyBuyingBriefJob(container as never, MONDAY_8 + 10 * 3_600_000)
    expect(notifications).toHaveLength(2)
    expect(fake.table("brief")).toHaveLength(1)
    // The only errors logged are the failed email attempts themselves.
    expect(logger.error.mock.calls.every(([m]) => /^\[email\] FAILED/.test(m as string))).toBe(true)
  })

  it("retries when the whole run threw (no brief stored), without double sending", async () => {
    const { container, notifications, fake } = fakeContainer()
    const create = fake.service.createForecastBriefs
    let fail = true
    fake.service.createForecastBriefs = async (d) => {
      if (fail) throw new Error("db down")
      return create(d)
    }
    await weeklyBuyingBriefJob(container as never, MONDAY_8)
    expect(fake.table("brief")).toHaveLength(0)
    fail = false
    await weeklyBuyingBriefJob(container as never, MONDAY_8 + 3_600_000)
    expect(notifications).toHaveLength(2)
  })

  it("without AI builds the deterministic brief, stores it and emails each staff address once", async () => {
    const { container, notifications, fake } = fakeContainer()
    await weeklyBuyingBriefJob(container as never, MONDAY_8)
    const [brief] = fake.table("brief")
    expect(brief.week_key).toBe("2026-10-12")
    expect(brief.source).toBe("deterministic")
    expect((brief.ai as { status: string }).status).toBe("disabled")
    expect(brief.text).toBe(brief.deterministic_text)
    expect(brief.text).toContain("Reorder now: 1 item,")
    expect(notifications).toHaveLength(2)
    expect(notifications[0]).toMatchObject({ template: "staff-buying-brief", channel: "email" })
    expect((notifications[0].content as { text: string }).text).toContain("Reorder now: 1 item,")
    // A later wake-up in the same week sends nothing new.
    await weeklyBuyingBriefJob(container as never, MONDAY_8 + 30 * 60_000)
    expect(notifications).toHaveLength(2)
    expect(fake.table("brief")).toHaveLength(1)
  })
})
