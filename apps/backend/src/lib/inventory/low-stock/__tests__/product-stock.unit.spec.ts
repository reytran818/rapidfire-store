import { loadCatalogIndex } from "../../restock/catalog-index"
import type { IndexItem, IndexVariant } from "../../restock/types"
import { evaluateProductStock, evaluateStock, purchasableUnits } from "../evaluate"

const variant = (over: Partial<IndexVariant> = {}): IndexVariant => ({
  variant_id: "v1",
  variant_sku: "v1-sku",
  variant_title: "1 unit",
  denomination: "1",
  required_quantity: 1,
  product_id: "p1",
  product_handle: "p1-handle",
  product_title: "Product One",
  product_status: "published",
  product_threshold: null,
  variant_threshold: null,
  manage_inventory: true,
  ...over,
})
const item = (id: string, stocked: number | null, reserved: number | null, variants: IndexVariant[], extra: Partial<IndexItem> = {}): IndexItem => ({
  inventory_item_id: id,
  sku: `${id}-sku`,
  title: id,
  stocked,
  reserved,
  variants,
  ...extra,
})

describe("purchasableUnits", () => {
  it("floors available over the units one size consumes", () => {
    expect(purchasableUnits(10, 3)).toBe(3)
    expect(purchasableUnits(9, 3)).toBe(3)
    expect(purchasableUnits(2, 3)).toBe(0)
  })
  it("is zero for no stock, negative stock or a bad requirement", () => {
    expect(purchasableUnits(0, 1)).toBe(0)
    expect(purchasableUnits(-4, 1)).toBe(0)
    expect(purchasableUnits(5, 0)).toBe(0)
    expect(purchasableUnits(Number.NaN, 1)).toBe(0)
  })
})

describe("sizes on StockRow", () => {
  it("counts a half-gram pool in raw half-grams per size (the gram figure is not used)", () => {
    // 56 g = 112 half-grams, 14 half-grams reserved.
    const pool = item(
      "pool",
      112,
      14,
      [
        variant({ variant_id: "g1", variant_title: "1g", required_quantity: 2 }),
        variant({ variant_id: "e", variant_title: "1/8 oz", required_quantity: 7 }),
        variant({ variant_id: "oz", variant_title: "1 oz", required_quantity: 56 }),
      ],
      { stock_unit: "half_gram" }
    )
    const [row] = evaluateStock({ items: [pool] })
    expect(row.available).toBe(49)
    expect(row.sizes.map((s) => [s.title, s.purchasable_units])).toEqual([
      ["1g", 49],
      ["1/8 oz", 14],
      ["1 oz", 1],
    ])
  })

  it("counts a pack pool in smallest-size units", () => {
    const pool = item("pack", 7, 1, [
      variant({ variant_id: "a", variant_title: "1 pack", required_quantity: 1 }),
      variant({ variant_id: "b", variant_title: "5 packs", required_quantity: 5 }),
    ])
    const [row] = evaluateStock({ items: [pool] })
    expect(row.sizes.map((s) => s.purchasable_units)).toEqual([6, 1])
  })

  it("gives zero units for an oversold item rather than a negative number", () => {
    const [row] = evaluateStock({ items: [item("x", 1, 4, [variant()])] })
    expect(row.available).toBe(-3)
    expect(row.sizes[0].purchasable_units).toBe(0)
  })

  it("lists a missing level as no_stock_level and still leaves drafts out", () => {
    const rows = evaluateStock({
      items: [
        item("ok", 5, 0, [variant()]),
        item("nolevel", null, null, [variant({ variant_id: "n" })]),
        item("draft", 5, 0, [variant({ variant_id: "d", product_status: "draft" })]),
      ],
    })
    expect(rows.map((r) => [r.inventory_item_id, r.state])).toEqual([["ok", "low"], ["nolevel", "no_stock_level"]])
  })
})

describe("evaluateProductStock", () => {
  const index = {
    items: [
      item("a", 10, 0, [variant({ variant_id: "va", product_id: "p1" })]),
      item("other", 3, 0, [variant({ variant_id: "vo", product_id: "p2", product_title: "Other" })]),
      item("none", null, null, [variant({ variant_id: "vn", product_id: "p3", product_title: "No level", variant_title: "1g" })]),
      item("untracked", 0, 0, [variant({ variant_id: "vu", product_id: "p4", product_title: "Untracked", manage_inventory: false })]),
      item("draft", 8, 0, [variant({ variant_id: "vd", product_id: "p5", product_title: "Draft", product_status: "draft" })]),
    ],
  }
  const stateOf = (productId: string) => evaluateProductStock(index, productId)

  it("returns only the requested product's items", () => {
    expect(stateOf("p1").map((r) => r.inventory_item_id)).toEqual(["a"])
    expect(stateOf("p2").map((r) => r.inventory_item_id)).toEqual(["other"])
    expect(stateOf("missing")).toEqual([])
  })

  it("matches evaluateStock for counted states", () => {
    const [row] = stateOf("p1")
    const [base] = evaluateStock({ items: [index.items[0]] })
    expect(row).toEqual(base)
    expect(row.state).toBe("ok")
  })

  it("reports no_stock_level, not 'out', when the warehouse has no level", () => {
    const [row] = stateOf("p3")
    expect(row.state).toBe("no_stock_level")
    expect(row.sizes).toEqual([{ variant_id: "vn", title: "1g", required_quantity: 1, purchasable_units: null }])
  })

  it("reports not_managed with no count", () => {
    const [row] = stateOf("p4")
    expect(row.state).toBe("not_managed")
    expect(row.sizes[0].purchasable_units).toBeNull()
  })

  it("reports not_listed for an unpublished product and sells none of it", () => {
    const [row] = stateOf("p5")
    expect(row.state).toBe("not_listed")
    expect(row.sizes[0].purchasable_units).toBe(0)
  })

  it("still says out when published and managed with a level of zero", () => {
    const [row] = evaluateProductStock({ items: [item("z", 0, 0, [variant({ product_id: "pz" })])] }, "pz")
    expect(row.state).toBe("out")
    expect(row.sizes[0].purchasable_units).toBe(0)
  })
})

describe("loadCatalogIndex product filter", () => {
  const rawDb = () => {
    const calls: Array<{ sql: string; bindings: readonly unknown[] }> = []
    return {
      calls,
      db: {
        raw: async (sql: string, bindings: readonly unknown[] = []) => {
          calls.push({ sql, bindings })
          return { rows: [] }
        },
        transaction: async (fn: (trx: unknown) => Promise<unknown>) => fn(undefined),
      },
    }
  }

  it("adds the product restriction and binds it after the location", async () => {
    const { db, calls } = rawDb()
    await loadCatalogIndex(db as never, "sloc_1", { productId: "prod_1" })
    expect(calls[0].bindings).toEqual(["sloc_1", "prod_1"])
    expect(calls[0].sql).toMatch(/v2\.product_id = \?/)
  })

  it("keeps the whole-catalog query when no product is given", async () => {
    const { db, calls } = rawDb()
    await loadCatalogIndex(db as never, "sloc_1")
    expect(calls[0].bindings).toEqual(["sloc_1"])
    expect(calls[0].sql).not.toMatch(/v2\.product_id/)
  })
})
