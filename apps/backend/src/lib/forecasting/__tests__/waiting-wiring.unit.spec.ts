import { GET } from "../../../api/admin/forecasting/route"
import { POST } from "../../../api/admin/forecasting/buying-list.csv/route"
import { runWeeklyBrief } from "../brief-run"
import { buildForecast } from "../build"
import { buyingLines, buyingListCsv } from "../csv"
import { filterItems, ListQuerySchema, matchesView } from "../filters"
import { resetWaitingCache } from "../../stock-alerts/waiting"
import { fakeForecastingService } from "./fake-service"
import { historyStarter, input, inventory, NOW, order, product } from "./fixtures"

const mockRun = { id: "run_1", built_at: new Date(NOW).toISOString(), summary: {} as Record<string, unknown> }
let mockItems: unknown[] = []
jest.mock("../store", () => ({
  ...jest.requireActual("../store"),
  latestRun: jest.fn(async () => mockRun),
  runItems: jest.fn(async () => mockItems),
}))
jest.mock("../../../api/admin/forecasting/helpers", () => ({
  ...jest.requireActual("../../../api/admin/forecasting/helpers"),
  loadLatest: jest.fn(async () => ({ run: mockRun, items: mockItems })),
}))

function forecast() {
  const orders = [historyStarter(120)]
  for (let d = 1; d < 60; d++) orders.push(order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: d }))
  return buildForecast(input({ products: [product("A", { title: "Alpha Kush 3.5g" })], inventory: [inventory("A_item", 2)], orders }))
}

/** A scope whose email module holds the given live back-in-stock requests (and nothing else). */
function scopeWith(productIds: string[]) {
  const rows = productIds.map((product_id, i) => ({
    id: `sa_${i}`,
    product_id,
    status: "active",
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  }))
  return {
    resolve: (key: string) => {
      if (key === "emailLifecycle") return { listStockAlerts: async (_f: unknown, c: { take: number; skip: number }) => rows.slice(c.skip, c.skip + c.take) }
      throw new Error(`unexpected ${key}`)
    },
  }
}

beforeEach(() => resetWaitingCache())

describe("waiting count wiring", () => {
  it("writes the per-product count on the first row of each product only, so a column sum is not double counted", () => {
    const { items } = forecast()
    const base = buyingLines(items, { A_item: 6 })[0]
    const second = { ...base, item: { ...base.item, inventory_item_id: "A_item_2", item_title: "A second item" } }
    const rows = buyingListCsv([base, second], undefined, { A: 3 }).trim().split("\r\n")
    expect(rows[1].endsWith('"3"')).toBe(true)
    expect(rows[2].endsWith('""')).toBe(true)
    expect(rows[0]).toContain("per product")
  })

  it("lists a product with waiting requests in the lost-demand view even with no other lost-demand flag", () => {
    const { items } = forecast()
    const plain = items.find((i) => !i.flags.includes("lost_demand"))!
    expect(matchesView(plain, "lost_demand")).toBe(false)
    expect(matchesView(plain, "lost_demand", { [plain.product_id]: 2 })).toBe(true)
    const query = ListQuerySchema.parse({ view: "lost_demand" })
    expect(filterItems(items, query).count).toBe(0)
    const withWaiting = filterItems(items, query, { [plain.product_id]: 2 })
    expect(withWaiting.count).toBeGreaterThan(0)
    expect(withWaiting.views.lost_demand).toBe(withWaiting.count)
  })

  it("runWeeklyBrief reads the live requests from the module and states them in the brief", async () => {
    const { summary, items } = forecast()
    mockRun.summary = summary as never
    mockRun.built_at = new Date().toISOString()
    mockItems = items
    const fake = fakeForecastingService()
    const { brief } = await runWeeklyBrief(scopeWith(["A", "A", "B"]) as never, { now: Date.now(), service: fake.service, ai: { aiEnabled: false } })
    expect(brief.text).toContain("3 back-in-stock requests waiting")
    expect((brief.facts as { lost_demand: { waiting_requests?: number } }).lost_demand.waiting_requests).toBe(3)
  })

  it("runWeeklyBrief leaves the brief as it was when the requests cannot be read", async () => {
    const { summary, items } = forecast()
    mockRun.summary = summary as never
    mockRun.built_at = new Date().toISOString()
    mockItems = items
    const broken = { resolve: () => ({ listStockAlerts: async () => { throw new Error("db down") } }) }
    const { brief } = await runWeeklyBrief(broken as never, { now: NOW, service: fakeForecastingService().service, ai: { aiEnabled: false } })
    expect(brief.text).not.toContain("back-in-stock")
  })

  it("the buying-list route joins counts to the right product, first row only", async () => {
    const { items } = forecast()
    mockItems = items
    const pid = items[0].product_id
    const sent: string[] = []
    const res = { setHeader: jest.fn(), send: (body: string) => sent.push(body) }
    await POST({ scope: scopeWith([pid, pid]), body: { quantities: { [items[0].inventory_item_id]: 4 } } } as never, res as never)
    const rows = sent[0].replace("﻿", "").trim().split("\r\n")
    expect(rows[1].endsWith('"2"')).toBe(true)
  })

  it("the forecast route lists a waiting-only product in the lost-demand view and returns counts for the page", async () => {
    const { items } = forecast()
    mockItems = items.map((i) => ({ ...i, flags: i.flags.filter((f) => f !== "lost_demand") }))
    const pid = items[0].product_id
    let body: { count: number; waiting: { total: number; by_product: Record<string, number> } } | undefined
    await GET({ scope: scopeWith([pid]), query: { view: "lost_demand" } } as never, { json: (b: never) => (body = b) } as never)
    expect(body!.count).toBeGreaterThan(0)
    expect(body!.waiting.by_product[pid]).toBe(1)
    expect(body!.waiting.total).toBe(1)
  })
})
