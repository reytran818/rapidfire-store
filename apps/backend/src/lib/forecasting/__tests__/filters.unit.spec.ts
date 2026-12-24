import { buildForecast } from "../build"
import { buyingLines, buyingListCsv, csvCell } from "../csv"
import { facets, filterItems, ListQuerySchema } from "../filters"
import { applySettingsPatch, normaliseSettings, SettingsPatchSchema } from "../settings"
import { DEFAULT_SETTINGS } from "../config"
import { loadSettings, saveSettings } from "../store"
import { fakeForecastingService } from "./fake-service"
import { historyStarter, input, inventory, order, product, settings } from "./fixtures"

function sample() {
  const orders = [historyStarter(120)]
  // A (acme, flower): fast, nearly out -> reorder now.
  for (let d = 1; d < 60; d++) orders.push(order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: d }))
  // B (zeta, edibles): slow with lots of stock -> slow mover.
  for (let d = 5; d < 120; d += 10) orders.push(order([{ variant: "B_v1", product: "B", qty: 1 }], { daysAgo: d }))
  return buildForecast(
    input({
      products: [
        product("A", { title: "Alpha Kush", brand: "acme" }),
        product("B", { title: "=Beta Gummies", brand: "zeta", category: ["cat_edibles", "Edibles"] }),
        product("C", { title: "Charlie Cart", brand: null }),
      ],
      inventory: [inventory("A_item", 2), inventory("B_item", 200), inventory("C_item", 7)],
      orders,
      brandNames: { acme: "Acme Farms", zeta: "Zeta Co" },
      settings: settings({ brands: { acme: { supplier: "Acme Wholesale", pack_size: 6 } } }),
    })
  ).items
}

const q = (raw: Record<string, unknown>) => ListQuerySchema.parse(raw)

describe("API list filters", () => {
  const items = sample()

  it("filters by view and counts every view", () => {
    const all = filterItems(items, q({}))
    expect(all.count).toBe(3)
    expect(all.views).toMatchObject({ all: 3, needs_reorder: 1, slow_movers: 1, dead_stock: 1 })
    expect(filterItems(items, q({ view: "needs_reorder" })).items.map((i) => i.inventory_item_id)).toEqual(["A_item"])
    expect(filterItems(items, q({ view: "slow_movers" })).items.map((i) => i.inventory_item_id)).toEqual(["B_item"])
    expect(filterItems(items, q({ view: "dead_stock" })).items.map((i) => i.inventory_item_id)).toEqual(["C_item"])
    expect(filterItems(items, q({ view: "low_cover" })).items.map((i) => i.inventory_item_id)).toEqual(["A_item"])
  })

  it("filters by brand (or no brand), category, confidence and text", () => {
    expect(filterItems(items, q({ brand: "zeta" })).items.map((i) => i.inventory_item_id)).toEqual(["B_item"])
    expect(filterItems(items, q({ brand: "none" })).items.map((i) => i.inventory_item_id)).toEqual(["C_item"])
    expect(filterItems(items, q({ category: "cat_edibles" })).count).toBe(1)
    expect(filterItems(items, q({ confidence: "high" })).items.map((i) => i.inventory_item_id)).toEqual(["A_item"])
    expect(filterItems(items, q({ q: "kush" })).count).toBe(1)
    // Views count within the other filters.
    expect(filterItems(items, q({ brand: "zeta" })).views.needs_reorder).toBe(0)
  })

  it("sorts and paginates", () => {
    expect(filterItems(items, q({ sort: "available" })).items.map((i) => i.available)).toEqual([2, 7, 200])
    expect(filterItems(items, q({ sort: "available", order: "desc" })).items[0].available).toBe(200)
    expect(filterItems(items, q({ sort: "title" })).items.map((i) => i.product_title)).toEqual(["=Beta Gummies", "Alpha Kush", "Charlie Cart"])
    const page = filterItems(items, q({ limit: "1", offset: "1" }))
    expect(page.items).toHaveLength(1)
    expect(page.count).toBe(3)
  })

  it("rejects unknown views and sorts", () => {
    expect(ListQuerySchema.safeParse({ view: "everything" }).success).toBe(false)
    expect(ListQuerySchema.safeParse({ sort: "price; drop table" }).success).toBe(false)
    expect(ListQuerySchema.safeParse({ limit: "100000" }).success).toBe(false)
  })

  it("builds brand and category facets", () => {
    const f = facets(items)
    expect(f.brands.map((b) => b.name)).toEqual(["Acme Farms", "No brand", "Zeta Co"])
    expect(f.categories.map((c) => c.name)).toEqual(["Edibles", "Flower"])
  })
})

describe("buying list CSV", () => {
  const items = sample()

  it("lists suggested items grouped by supplier with pack-rounded quantities", () => {
    const lines = buyingLines(items)
    expect(lines.map((l) => [l.item.supplier, l.quantity % 6])).toEqual([["Acme Wholesale", 0]])
    const csv = buyingListCsv(lines)
    const rows = csv.trim().split("\r\n")
    expect(rows[0]).toContain('"Supplier","Brand","Product"')
    expect(rows[1]).toMatch(/^"Acme Wholesale","Acme Farms","Alpha Kush"/)
    expect(rows[2]).toContain('"Total for Acme Wholesale"')
  })

  it("applies staff quantities: overrides, additions and 0 to drop", () => {
    const lines = buyingLines(items, { A_item: 0, B_item: 4 })
    expect(lines.map((l) => [l.item.inventory_item_id, l.quantity])).toEqual([["B_item", 4]])
    const csv = buyingListCsv(lines)
    // A title starting with "=" cannot run as a spreadsheet formula.
    expect(csv).toContain(`"'=Beta Gummies"`)
  })

  it("quotes and neutralises cells", () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell("+1")).toBe(`"'+1"`)
    expect(csvCell("-2 pack")).toBe(`"'-2 pack"`)
    expect(csvCell(null)).toBe('""')
    expect(csvCell(12)).toBe('"12"')
  })

  it("neutralises every formula start: leading space, tab, CR, LF and full-width = + - @", () => {
    for (const bad of ["=1+1", "+1+1", "-1+1", "@SUM(A1)", " =1+1", "\t=1+1", "\r=1+1", "\n=1+1", "\uFF1D1+1", "\uFF0B1", "\uFF0D1", "\uFF20SUM(A1)", "  -x"]) {
      expect(csvCell(bad)).toBe(`"'${bad}"`)
    }
    expect(csvCell("Blue Dream")).toBe('"Blue Dream"')
    expect(csvCell("a =b")).toBe('"a =b"')
  })

  it("leaves plain negative numbers alone", () => {
    expect(csvCell(-5)).toBe('"-5"')
    expect(csvCell("-2")).toBe('"-2"')
    expect(csvCell("-2.5")).toBe('"-2.5"')
    expect(csvCell("-.5")).toBe('"-.5"')
    // Not plain numbers: still guarded.
    for (const bad of ["-2+3", "-2e3x", "-", "--2", "-2 ", "+2"]) expect(csvCell(bad)).toBe(`"'${bad}"`)
  })
})

describe("settings", () => {
  it("validates ranges and merges brands", () => {
    expect(SettingsPatchSchema.safeParse({ service_level: 1.2 }).success).toBe(false)
    expect(SettingsPatchSchema.safeParse({ half_life_days: 1 }).success).toBe(false)
    expect(SettingsPatchSchema.safeParse({ brands: { "Bad Slug": { lead_time_days: 3 } } }).success).toBe(false)
    expect(SettingsPatchSchema.safeParse({ unknown: 1 }).success).toBe(false)
    const one = applySettingsPatch(normaliseSettings(null), SettingsPatchSchema.parse({ target_coverage_days: 28, brands: { acme: { lead_time_days: 10, pack_size: 6 } } }))
    expect(one.target_coverage_days).toBe(28)
    expect(one.brands.acme).toEqual({ lead_time_days: 10, pack_size: 6, pack_size_unit: "legacy_pool_units" })
    const two = applySettingsPatch(one, SettingsPatchSchema.parse({ brands: { acme: { lead_time_days: 5 }, zeta: { supplier: "Zeta Dist" } } }))
    expect(two.brands).toEqual({ acme: { lead_time_days: 5 }, zeta: { supplier: "Zeta Dist" } })
    expect(applySettingsPatch(two, SettingsPatchSchema.parse({ brands: { acme: null } })).brands).toEqual({ zeta: { supplier: "Zeta Dist" } })
  })

  it("saving replaces the stored row, so a removed brand is gone", async () => {
    const { service, table } = fakeForecastingService()
    await saveSettings(service, SettingsPatchSchema.parse({ brands: { acme: { pack_size: 4 } } }), "user_1")
    await saveSettings(service, SettingsPatchSchema.parse({ brands: { acme: null }, half_life_days: 21 }), "user_1")
    expect(table("setting")).toHaveLength(1)
    expect(await loadSettings(service)).toEqual({ ...DEFAULT_SETTINGS, half_life_days: 21, brands: {} })
  })

  it("falls back to defaults for missing or corrupt stored settings", () => {
    expect(normaliseSettings(undefined)).toEqual({ ...DEFAULT_SETTINGS, brands: {} })
    expect(normaliseSettings({ service_level: "high" })).toEqual({ ...DEFAULT_SETTINGS, brands: {} })
    expect(normaliseSettings({ half_life_days: 14 }).half_life_days).toBe(14)
  })
})

it("keeps gram and pack supplier totals separate in the buying CSV", () => {
  const base = sample()[0]
  const csv = buyingListCsv([
    { item: { ...base, unit_label: "g" }, quantity: 448 },
    { item: { ...base, unit_label: "units" }, quantity: 6 },
  ])
  const totals = csv.split("\r\n").filter((row) => row.includes("Total for"))
  expect(totals).toHaveLength(2)
  expect(totals.some((row) => row.includes('"g","448"'))).toBe(true)
  expect(totals.some((row) => row.includes('"units","6"'))).toBe(true)
})
