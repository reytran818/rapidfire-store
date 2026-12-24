import { KEEP_ITEM_RUNS } from "../config"
import { buildForecast } from "../build"
import { saveBrief, composeBrief } from "../brief"
import { SettingsPatchSchema } from "../settings"
import { clearItemCache, latestRun, loadSettings, runItems, saveRun, saveSettings } from "../store"
import { fakeForecastingService } from "./fake-service"
import { historyStarter, input, inventory, NOW, order, product } from "./fixtures"

function result() {
  return buildForecast(
    input({
      products: [product("A"), product("B"), product("C")],
      inventory: [inventory("A_item", 5), inventory("B_item", 6), inventory("C_item", 7)],
      orders: [historyStarter(), order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: 3 })],
    })
  )
}

const meta = (now = NOW) => ({ trigger: "nightly", duration_ms: 5, settings: input({}).settings, now })

describe("saveRun writes the run row last (M7)", () => {
  beforeEach(() => clearItemCache())

  it("every item row exists before the run row, so latestRun never sees a partial run", async () => {
    const { service, table } = fakeForecastingService()
    const seen: number[] = []
    const create = service.createForecastRuns
    service.createForecastRuns = async (data) => {
      seen.push(table("item").length)
      return create(data)
    }
    const run = await saveRun(service, result(), meta())
    expect(seen).toEqual([3])
    expect(run.item_count).toBe(3)
    expect(table("item").every((r) => r.run_id === run.id)).toBe(true)
    expect(run.id).toMatch(/^fcrun_/)
  })

  it("a build that dies while writing items leaves no run and no item rows", async () => {
    const { service, table } = fakeForecastingService()
    const create = service.createForecastItemRows
    let calls = 0
    service.createForecastItemRows = async (data) => {
      if (++calls === 2) throw new Error("db down")
      return create(data)
    }
    // 600 items = two chunks of 500.
    const big = result()
    big.items = Array.from({ length: 600 }, (_, i) => ({ ...big.items[0], inventory_item_id: `i_${i}` }))
    await expect(saveRun(service, big, meta())).rejects.toThrow("db down")
    expect(await latestRun(service)).toBeNull()
    expect(table("run")).toHaveLength(0)
    expect(table("item")).toHaveLength(0)
  })

  it("a failure writing the run row cleans up the items too", async () => {
    const { service, table } = fakeForecastingService()
    service.createForecastRuns = async () => {
      throw new Error("db down")
    }
    await expect(saveRun(service, result(), meta())).rejects.toThrow("db down")
    expect(table("item")).toHaveLength(0)
  })

  it("the next build removes orphan item rows of a build that was killed", async () => {
    const { service, table } = fakeForecastingService()
    await service.createForecastItemRows([{ run_id: "fcrun_dead", inventory_item_id: "x", data: {} }])
    await saveRun(service, result(), meta())
    expect(table("item").some((r) => r.run_id === "fcrun_dead")).toBe(false)
    expect(table("item")).toHaveLength(3)
  })

  it("keeps item rows for the newest KEEP_ITEM_RUNS runs only", async () => {
    const { service, table } = fakeForecastingService()
    for (let i = 0; i < KEEP_ITEM_RUNS + 2; i++) await saveRun(service, result(), meta(NOW + i * 60_000))
    expect(table("run")).toHaveLength(KEEP_ITEM_RUNS + 2)
    expect(table("item")).toHaveLength(3 * KEEP_ITEM_RUNS)
  })
})

describe("runItems cache", () => {
  beforeEach(() => clearItemCache())

  it("never caches a read whose row count differs from item_count", async () => {
    const { service } = fakeForecastingService()
    await service.createForecastItemRows([
      { run_id: "r1", inventory_item_id: "a", data: { inventory_item_id: "a" } },
      { run_id: "r1", inventory_item_id: "b", data: { inventory_item_id: "b" } },
    ])
    const ref = { id: "r1", item_count: 3 }
    expect(await runItems(service, ref)).toHaveLength(2) // partial: not cached
    await service.createForecastItemRows([{ run_id: "r1", inventory_item_id: "c", data: { inventory_item_id: "c" } }])
    expect(await runItems(service, ref)).toHaveLength(3) // sees the late rows
  })

  it("caches a complete read, and a new run id or item_count invalidates it", async () => {
    const { service } = fakeForecastingService()
    const list = jest.spyOn(service, "listForecastItemRows")
    await service.createForecastItemRows([{ run_id: "r1", inventory_item_id: "a", data: { inventory_item_id: "a" } }])
    expect(await runItems(service, { id: "r1", item_count: 1 })).toHaveLength(1)
    expect(await runItems(service, { id: "r1", item_count: 1 })).toHaveLength(1)
    expect(list).toHaveBeenCalledTimes(1)
    // Another process rebuilt: new run id -> miss.
    await service.createForecastItemRows([{ run_id: "r2", inventory_item_id: "a", data: { inventory_item_id: "a" } }, { run_id: "r2", inventory_item_id: "b", data: { inventory_item_id: "b" } }])
    expect(await runItems(service, { id: "r2", item_count: 2 })).toHaveLength(2)
    expect(list).toHaveBeenCalledTimes(2)
    // Same id with a different item_count -> miss as well.
    expect(await runItems(service, { id: "r2", item_count: 5 })).toHaveLength(2)
    expect(list).toHaveBeenCalledTimes(3)
  })

  it("accepts a bare run id (looks the item_count up)", async () => {
    const { service } = fakeForecastingService()
    const run = await saveRun(service, result(), meta())
    clearItemCache()
    expect(await runItems(service, run.id)).toHaveLength(3)
  })
})

describe("settings and brief saves replace atomically", () => {
  it("settings are never deleted and recreated by the caller; the patch is applied inside the replace", async () => {
    const { service, table } = fakeForecastingService()
    const del = jest.spyOn(service, "deleteForecastSettings")
    await Promise.all([
      saveSettings(service, SettingsPatchSchema.parse({ half_life_days: 21 }), "u1"),
      saveSettings(service, SettingsPatchSchema.parse({ brands: { acme: { pack_size: 4 } } }), "u2"),
    ])
    expect(del).not.toHaveBeenCalled()
    expect(table("setting")).toHaveLength(1)
    const settings = await loadSettings(service)
    expect(settings.half_life_days).toBe(21)
    expect(settings.brands.acme).toEqual({ pack_size: 4, pack_size_unit: "legacy_pool_units" })
  })

  it("saving a brief replaces the week's row and keeps its email record", async () => {
    const { service, table } = fakeForecastingService()
    const r = result()
    const brief = await composeBrief(r.summary, r.items, NOW, { aiEnabled: false })
    const first = await saveBrief(service, brief, null, NOW)
    await service.updateForecastBriefs({ id: first.id, email: { sent: 2, skipped: 0, failed: 0, recipients: 2, at: "x" } })
    const second = await saveBrief(service, brief, null, NOW + 1000)
    expect(table("brief")).toHaveLength(1)
    expect(second.email).toMatchObject({ sent: 2, recipients: 2 })
  })
})
