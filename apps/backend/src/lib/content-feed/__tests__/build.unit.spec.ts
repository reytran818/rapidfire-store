import { emptyLabState } from "../../lab-data/types"
import type { CatalogIndex } from "../../inventory/restock/types"
import { buildContentItem, inStockOf, labView, sizeAvailability, type ContentInput } from "../build"

const variant = (id: string, required: number, over: Record<string, unknown> = {}) => ({
  variant_id: id, variant_sku: null, variant_title: id, denomination: null, required_quantity: required,
  product_id: "prod_1", product_handle: "h", product_title: "T", product_status: "published", ...over,
})
const index = (items: Array<{ stocked: number | null; reserved: number | null; variants: ReturnType<typeof variant>[]; stock_unit?: "half_gram" }>): CatalogIndex => ({
  items: items.map((i, n) => ({ inventory_item_id: `iitem_${n}`, sku: null, title: null, ...i })),
})

describe("sizeAvailability", () => {
  it("counts reservations and a pool's required quantity (a half-gram pool: 7 half-grams per eighth)", () => {
    const a = sizeAvailability(index([{ stocked: 20, reserved: 8, stock_unit: "half_gram", variants: [variant("gram", 2), variant("eighth", 7)] }]))
    expect(a.get("gram")).toEqual({ units: 6, state: "in_stock" })
    expect(a.get("eighth")).toEqual({ units: 1, state: "in_stock" })
  })

  it("is out of stock when everything is reserved, and unknown without a stock level", () => {
    const a = sizeAvailability(index([
      { stocked: 5, reserved: 5, variants: [variant("a", 1)] },
      { stocked: null, reserved: null, variants: [variant("b", 1)] },
    ]))
    expect(a.get("a")).toEqual({ units: 0, state: "out_of_stock" })
    expect(a.get("b")).toEqual({ units: null, state: "no_stock_level" })
  })

  it("does not claim a count for a size Medusa does not track", () => {
    const a = sizeAvailability(index([{ stocked: 9, reserved: 0, variants: [variant("a", 1, { manage_inventory: false })] }]))
    expect(a.get("a")).toEqual({ units: null, state: "not_tracked" })
  })

  it("takes the scarcest item when a size draws on two", () => {
    const a = sizeAvailability(index([
      { stocked: 10, reserved: 0, variants: [variant("kit", 1)] },
      { stocked: 0, reserved: 0, variants: [variant("kit", 1)] },
    ]))
    expect(a.get("kit")?.state).toBe("out_of_stock")
  })
})

describe("inStockOf", () => {
  it("is true on any sellable size, false when all tracked sizes are out, null when unknown", () => {
    expect(inStockOf([{ state: "out_of_stock" }, { state: "in_stock" }])).toBe(true)
    expect(inStockOf([{ state: "out_of_stock" }])).toBe(false)
    expect(inStockOf([{ state: "no_stock_level" }])).toBeNull()
    expect(inStockOf([{ state: "not_tracked" }])).toBeNull()
    expect(inStockOf([])).toBeNull()
  })
})

describe("labView", () => {
  const state = (over: Record<string, unknown>) => ({ ...emptyLabState(), ...over }) as never

  it.each([false, true])("exposes only COA status, never quote permission or lab facts (backed=%s)", (coaBacked) => {
    const lab = labView({
      state: state({ thc_percentage: 24.5, cbd_percentage: 0.4, potency_unit: "percent", terpenes: ["myrcene"], lab_name: "Lab", lab_tested_at: "2026-09-01" }),
      meta: { data_source: "coa_ai" }, coaBacked,
    })
    expect(lab).toEqual({ coa_backed: coaBacked })
  })

  it("does not offer placeholder potency or quote permission", () => {
    expect(labView({ state: state({ thc_percentage: 0 }), meta: { data_source: null }, coaBacked: false }))
      .toEqual({ coa_backed: false })
  })

  it("never carries feelings into the feed (advertising may not use effect wording)", () => {
    for (const source of ["staff", "ai_suggested"] as const) {
      const lab = labView({ state: state({ effects: ["relaxed"] }), meta: { effects_source: source }, coaBacked: true })
      expect(Object.keys(lab).filter((k) => k.startsWith("feelings"))).toEqual([])
      expect(JSON.stringify(lab)).not.toContain("relaxed")
    }
  })
})

describe("buildContentItem", () => {
  const input = (over: Partial<ContentInput> = {}): ContentInput => ({
    id: "prod_1", handle: "h", title: "T", status: "published", inStoreChannel: true, thumbnail: "https://example.com/a.webp",
    created_at: "2026-10-05T00:00:00.000Z",
    metadata: { published_at: "2026-10-06T00:00:00.000Z" },
    brand: "acme", categories: ["Flower"],
    images: [{ url: "https://example.com/a.webp", metadata: { alt: "A jar of flower" } }, { url: "https://example.com/b.webp", metadata: {} }],
    variants: [{ id: "v1", title: "1/8" }],
    availability: new Map([["v1", { units: 3, state: "in_stock" as const }]]),
    lab: { state: emptyLabState(), meta: {}, coaBacked: false },
    movements: [{ inventory_item_id: "i", reason: "restock_import", stocked_before: 0, reserved_before: 0, stocked_after: 5, reserved_after: 0, created_at: "2026-10-07T00:00:00.000Z" }],
    ledgerStart: "2026-10-01T00:00:00.000Z",
    ...over,
  })

  it("says a product is new from its publish and first stock dates, and carries the alt text it has", () => {
    const item = buildContentItem(input())
    expect(item.new_since).toBe("2026-10-07T00:00:00.000Z")
    expect(item.published_at).toBe("2026-10-06T00:00:00.000Z")
    expect(item.first_in_stock_at).toBe("2026-10-07T00:00:00.000Z")
    expect(item.thumbnail).toEqual({ url: "https://example.com/a.webp", alt: "A jar of flower" })
    expect(item.images[1].alt).toBeNull()
    expect(item.in_stock).toBe(true)
    expect(item.sizes[0]).toMatchObject({ variant_id: "v1", purchasable_units: 3, state: "in_stock" })
  })

  it.each([false, undefined])("fails closed on stocked inventory without confirmed store channel membership (%p)", (inStoreChannel) => {
    const item = buildContentItem(input({ inStoreChannel }))
    expect(item.in_stock).toBeNull()
    expect(item.sizes[0]).toMatchObject({ purchasable_units: null, state: "no_stock_level" })
  })

  it("does not claim availability after a product is unpublished", () => {
    expect(buildContentItem(input({ status: "draft" })).in_stock).toBeNull()
  })

  it("never calls a product imported into a fresh store new, nor its import day the day it came into stock", () => {
    const item = buildContentItem(input({ metadata: { published_at: "2026-06-18T00:00:00.000Z" } }))
    expect(item).toMatchObject({ new_since: null, first_in_stock_at: null, new_history_complete: false, published_at: "2026-06-18T00:00:00.000Z" })
  })

  it("never calls an imported product new: created before the ledger, new_since is null whatever the dates say", () => {
    const item = buildContentItem(input({ created_at: "2026-09-20T00:00:00.000Z", metadata: { published_at: "2026-10-06T00:00:00.000Z" } }))
    expect(item.new_since).toBeNull()
    expect(item.first_in_stock_at).toBeNull()
    expect(item.new_history_complete).toBe(false)
  })

  it("is not new while it has never been in stock or has no publish stamp", () => {
    expect(buildContentItem(input({ movements: [] })).new_since).toBeNull()
    expect(buildContentItem(input({ metadata: {} })).new_since).toBeNull()
  })

  it("ignores a publish stamp that is not a date", () => {
    expect(buildContentItem(input({ metadata: { published_at: "soon" } })).published_at).toBeNull()
  })
})
