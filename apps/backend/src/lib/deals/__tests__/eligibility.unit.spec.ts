import { DEAL_SEEDS, DealConfig } from "../config"
import {
  CatalogProduct,
  CatalogVariant,
  bundleSizeVariant,
  eligibleForVariation,
  maxUnitsPerStrain,
  pickVariantForDenomination,
  variantInStock,
} from "../eligibility"

const v = (id: string, title: string, denomination: number | null, price_cents: number | null, available: number | null = 10, extra: Partial<CatalogVariant> = {}): CatalogVariant => ({
  id,
  title,
  denomination,
  price_cents,
  available,
  manage_inventory: true,
  ...extra,
})

const flower = (id: string, variants: CatalogVariant[], categories = ["flower"]): CatalogProduct => ({
  id,
  handle: id,
  title: `Strain ${id}`,
  category_handles: categories,
  variants,
})

const deal = (id: string): DealConfig => ({ status: "active", ...DEAL_SEEDS.find((d) => d.id === id)! }) as DealConfig

describe("pickVariantForDenomination", () => {
  it("finds the size by its numeric denomination and prefers a plainly titled one", () => {
    const variants = [v("odd", "11g jar", 1, 5000), v("std", "1oz", 1, 14000), v("half", "0.5oz", 0.5, 8000)]
    expect(pickVariantForDenomination(variants, 1)?.id).toBe("std")
    expect(pickVariantForDenomination(variants, 0.5)?.id).toBe("half")
    expect(pickVariantForDenomination(variants, 2)).toBeNull()
  })
  it("ignores unpriced variants", () => {
    expect(pickVariantForDenomination([v("x", "1oz", 1, null)], 1)).toBeNull()
  })
})

describe("eligibleForVariation", () => {
  const byo = deal("build-your-own-oz")
  const eighth = byo.variations[0]

  it("keeps flower with an in-stock 1/8 oz size and drops the rest", () => {
    const products = [
      flower("a", [v("a1", "0.125oz", 0.125, 2400), v("a2", "1oz", 1, 14000)]),
      flower("b", [v("b1", "0.125oz", 0.125, 2400, 0)]),
      flower("c", [v("c1", "0.25oz", 0.25, 4000)]),
      flower("d", [v("d1", "0.125oz", 0.125, 2400)], ["vapes"]),
    ]
    const result = eligibleForVariation(byo, eighth, products)
    expect(result.map((r) => r.product.id)).toEqual(["a"])
    expect(result[0].size.id).toBe("a1")
  })

  it("backorderable and untracked sizes count as available", () => {
    const products = [
      flower("a", [v("a1", "0.125oz", 0.125, 2400, 0, { allow_backorder: true })]),
      flower("b", [v("b1", "0.125oz", 0.125, 2400, null, { manage_inventory: false })]),
    ]
    expect(eligibleForVariation(byo, eighth, products).map((r) => r.product.id)).toEqual(["a", "b"])
  })

  it("the edibles and pre-rolls deals take products of either category", () => {
    const five = deal("edibles-prerolls-5")
    const products = [
      flower("e", [v("e1", "1 unit", 1, 800)], ["edibles"]),
      flower("p", [v("p1", "1 unit", 1, 900)], ["pre-rolls"]),
      flower("f", [v("f1", "1 unit", 1, 900)], ["flower"]),
    ]
    expect(eligibleForVariation(five, five.variations[0], products).map((r) => r.category_handle)).toEqual(["edibles", "pre-rolls"])
  })
})

describe("bundleSizeVariant", () => {
  it("is the variant that is exactly the whole bundle amount", () => {
    const byo = deal("build-your-own-oz")
    const product = flower("a", [v("a1", "0.125oz", 0.125, 2400), v("a2", "1oz", 1, 14000)])
    expect(bundleSizeVariant(product, byo.variations[0], product.variants[0])?.id).toBe("a2")
  })
  it("is null when the unit already is the bundle amount or the size does not exist", () => {
    const one = { total_units: 1, denomination_per_unit: 1, unit_label: "oz", fixed_price_cents: null }
    const product = flower("a", [v("a2", "1oz", 1, 14000)])
    expect(bundleSizeVariant(product, one, product.variants[0])).toBeNull()
    const noOz = flower("b", [v("b1", "0.125oz", 0.125, 2400)])
    expect(bundleSizeVariant(noOz, deal("build-your-own-oz").variations[0], noOz.variants[0])).toBeNull()
  })
})

describe("maxUnitsPerStrain", () => {
  const byo = deal("build-your-own-oz") // max 2, low stock threshold 3
  const eighth = byo.variations[0]
  it("is the deal's limit, one when stock is at the low-stock threshold, never more than is in stock", () => {
    expect(maxUnitsPerStrain(byo, eighth, v("x", "0.125oz", 0.125, 1, 10))).toBe(2)
    expect(maxUnitsPerStrain(byo, eighth, v("x", "0.125oz", 0.125, 1, 3))).toBe(1)
    expect(maxUnitsPerStrain(byo, eighth, v("x", "0.125oz", 0.125, 1, 1))).toBe(1)
    expect(maxUnitsPerStrain(byo, eighth, v("x", "0.125oz", 0.125, 1, 0))).toBe(0)
  })
  it("one per strain deals stay at one and a bundle smaller than the limit caps it", () => {
    const mm = deal("mix-match-4oz")
    expect(maxUnitsPerStrain(mm, mm.variations[0], v("x", "1oz", 1, 1, 50))).toBe(1)
    expect(maxUnitsPerStrain({ max_per_strain: 9, low_stock_threshold: null }, { total_units: 3, denomination_per_unit: 1, unit_label: "g" }, v("x", "1g", 1, 1, 50))).toBe(3)
  })
})

// Null from Medusa can mean that a managed variant has no inventory-item links.
it.each([true, undefined])("unknown stock with manage_inventory=%s is unavailable", (manage_inventory) => {
  const size = v("unknown", "0.125oz", 0.125, 2400, null, { manage_inventory })
  const byo = deal("build-your-own-oz")
  expect(variantInStock(size)).toBe(false)
  expect(eligibleForVariation(byo, byo.variations[0], [flower("unknown", [size])])).toEqual([])
  expect(maxUnitsPerStrain(byo, byo.variations[0], size)).toBe(0)
})

it.each([{ manage_inventory: false }, { allow_backorder: true }])("explicit stock bypass %j remains available", (extra) => {
  expect(variantInStock(v("bypass", "1g", 1, 2400, null, extra))).toBe(true)
})
