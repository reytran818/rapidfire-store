import { conversionConfirmed, convertFlowerPools } from "../convert-pools"
import { buildForecast } from "../../forecasting/build"
import { historyStarter, input, inventory, order, poolProduct, settings } from "../../forecasting/__tests__/fixtures"
import { reconcileLevel } from "../ledger"

// Compile the real statements without opening a connection. Quoted question
// marks are still placeholders to Knex, including regex quantifiers.
const sqlCompiler = require("knex")({ client: "pg" })
afterAll(() => sqlCompiler.destroy())

jest.mock("../restock/catalog-index", () => ({ loadCatalogIndex: jest.fn(async () => ({ items: [{ inventory_item_id: "pool", sku: "flower-pool", variants: [{ variant_id: "v1", variant_title: "0.125oz" }, { variant_id: "v2", variant_title: "1oz" }] }] })) }))
jest.mock("../settle", () => ({ dbOf: (scope: any) => scope.resolve("db"), warehouseId: async () => "warehouse" }))
jest.mock("../ledger", () => ({ reconcileLevel: jest.fn(async () => []) }))

function fixture(options: { changed?: boolean; fail?: string; pack?: number } = {}) {
  let state = {
    products: [{ id: "W", metadata: { reorder_pack_size: options.pack ?? 8 } as Record<string, unknown> }],
    item: { id: "pool", sku: "flower-pool", metadata: {} },
    levels: [{ id: "level", location_id: "warehouse", stocked_quantity: 19, reserved_quantity: 3, incoming_quantity: 2 }],
    links: [{ id: "link1", variant_id: "v1", required_quantity: 1 }, { id: "link2", variant_id: "v2", required_quantity: 8 }],
    reservations: [{ id: "r1", location_id: "warehouse", quantity: 1 }, { id: "r2", location_id: "warehouse", quantity: 2 }],
  }
  let locked = false
  const writes: string[] = []
  const db: any = {
    async transaction(fn: any) {
      const before = structuredClone(state)
      try { return await fn(db) } catch (e) { state = before; throw e }
    },
    async raw(sql: string, args: any[] = []) {
      sqlCompiler.raw(sql, args).toSQL()
      if (sql.startsWith("select id, metadata")) return { rows: structuredClone(state.products) }
      if (sql.startsWith("select id, title")) return { rows: [{ id: "v1", title: "0.125oz" }, { id: "v2", title: "1oz" }] }
      if (sql.startsWith("select id, sku")) {
        if (options.changed && locked) state.levels[0].stocked_quantity++
        return { rows: [structuredClone(state.item)] }
      }
      if (sql.startsWith("select id, location_id, stocked")) return { rows: structuredClone(state.levels) }
      if (sql.startsWith("select id, variant_id")) return { rows: structuredClone(state.links) }
      if (sql.startsWith("select id, location_id, quantity")) return { rows: structuredClone(state.reservations) }
      if (!sql.startsWith("update")) return { rows: [] }
      expect(locked).toBe(true)
      writes.push(sql)
      if (options.fail && sql.includes(options.fail)) throw new Error("injected write failure")
      if (sql.startsWith("update product set metadata") && sql.includes("reorder_pack_size")) {
        state.products[0].metadata.reorder_pack_size = Math.floor(Number(state.products[0].metadata.reorder_pack_size)) * args[0] / 2
        state.products[0].metadata.reorder_pack_size_unit = "g"
      }
      if (sql.startsWith("update inventory_level")) {
        Object.assign(state.levels[0], { stocked_quantity: args[0], reserved_quantity: args[2], incoming_quantity: args[4] })
        expect(JSON.parse(args[1]).value).toBe(String(args[0]))
        expect(JSON.parse(args[3]).value).toBe(String(args[2]))
      }
      if (sql.startsWith("update reservation_item")) state.reservations.find((r) => r.id === args[2])!.quantity = args[0]
      if (sql.startsWith("update product_variant_inventory_item")) state.links.find((l) => l.id === args[1])!.required_quantity = args[0]
      if (sql.startsWith("update inventory_item")) state.item.metadata = { stock_unit: "half_gram", stock_conversion_factor: args[0] }
      return { rows: [] }
    },
  }
  const scope: any = { resolve: (key: string) => key === "db" ? db : { execute: async (key: string, fn: () => Promise<any>) => {
    expect(key).toBe("pool")
    locked = true
    try { return await fn() } finally { locked = false }
  } } }
  return { scope, state: () => state, writes }
}

beforeEach(() => jest.clearAllMocks())

describe("atomic flower pool conversion", () => {
  it("dry run prints before/after without writing", async () => {
    const f = fixture()
    const lines: string[] = []
    const result = await convertFlowerPools(f.scope, false, (line) => lines.push(line))
    expect(result.planned).toBe(1)
    expect(f.writes).toEqual([])
    expect(lines.join("\n")).toMatch(/stocked 19 -> 133, reserved 3 -> 21/)
  })
  it("scales all active reservations, stock mirrors and kit links once under the lock", async () => {
    const f = fixture()
    expect((await convertFlowerPools(f.scope, true, () => {})).converted).toBe(1)
    expect(f.state().levels[0]).toMatchObject({ stocked_quantity: 133, reserved_quantity: 21, incoming_quantity: 14 })
    expect(f.state().reservations.map((r) => r.quantity)).toEqual([7, 14])
    expect(f.state().links.map((r) => r.required_quantity)).toEqual([7, 56])
    expect(reconcileLevel).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ reason: "unit_conversion", metadata: { stock_unit: "half_gram", conversion_factor: 7 } }))
    const writes = f.writes.length
    expect((await convertFlowerPools(f.scope, true, () => {})).skipped).toBe(1)
    expect(f.writes).toHaveLength(writes)
  })
  it("skips a pool changed since its snapshot", async () => {
    const f = fixture({ changed: true })
    expect((await convertFlowerPools(f.scope, true, () => {})).skipped).toBe(1)
    expect(f.writes).toEqual([])
  })
  it("rolls back the entire pool if a write fails after stock was scaled", async () => {
    const f = fixture({ fail: "update reservation_item" })
    expect((await convertFlowerPools(f.scope, true, () => {})).refused).toBe(1)
    expect(f.state().levels[0].stocked_quantity).toBe(19)
    expect(f.state().item.metadata).toEqual({})
  })
})


describe("conversion command arguments", () => {
  it("accepts the documented separator form even when Medusa drops positional args", () => {
    expect(conversionConfirmed([], ["node", "medusa", "exec", "script.ts", "--", "--confirm"])).toBe(true)
    expect(conversionConfirmed([], ["node", "medusa", "exec", "script.ts"])).toBe(false)
  })
  it("refuses unknown flags instead of accidentally writing", () => {
    expect(() => conversionConfirmed([], ["node", "medusa", "exec", "script.ts", "--", "--force"])).toThrow(/Only --confirm/)
  })
})


describe("conversion to forecast supplier quantities", () => {
  it.each(["product", "legacy-brand", "grams-brand"])("preserves physical supplier pack size through conversion for %s", async (source) => {
    const f = fixture()
    const forecast = () => {
      const state = f.state()
      const p = poolProduct("W")
      p.metadata = { ...p.metadata, ...state.products[0].metadata, low_stock_threshold: 100 }
      p.variants = p.variants!.slice(0, 2).map((v, i) => ({ ...v, id: i ? "v2" : "v1", inventory_items: [{ inventory_item_id: "pool", required_quantity: state.links[i].required_quantity }] }))
      return buildForecast(input({ products: [p], inventory: [{ ...inventory("pool", 0), metadata: state.item.metadata }], orders: [historyStarter(), order([{ variant: "v1", product: "W", qty: 1 }], { daysAgo: 5 })], settings: settings({ brands: source === "product" ? {} : { acme: { pack_size: 8, ...(source === "grams-brand" ? { pack_size_unit: "g" } : {}) } } } as any) })).items[0]
    }
    if (source !== "grams-brand") expect(forecast().suggested_qty % 8).toBe(0)
    expect((await convertFlowerPools(f.scope, true, () => {})).converted).toBe(1)
    expect(f.state().products[0].metadata).toMatchObject({ reorder_pack_size: 28, reorder_pack_size_unit: "g" })
    const item = forecast()
    expect(item.unit_label).toBe("g")
    expect(item.pack_size).toBe(28)
    expect(item.suggested_qty).toBeGreaterThan(0)
    expect(item.suggested_qty % 28).toBe(0)
    const pack = f.state().products[0].metadata.reorder_pack_size
    await convertFlowerPools(f.scope, true, () => {})
    expect(f.state().products[0].metadata.reorder_pack_size).toBe(pack)
  })
})
