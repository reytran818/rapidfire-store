import {
  matchBrand,
  proposeHandle,
  proposeSizes,
  proposeTitle,
  sizeLabel,
  suggestCategory,
  suggestSubcategory,
  suggestTier,
  titleCase,
  uniqueHandle,
  variantTitle,
} from "../catalog"
import { findDuplicates } from "../duplicates"
import { normaliseExtraction } from "../normalise"
import { cartExtraction, flowerExtraction, gummyExtraction, vocab } from "./fixtures"

describe("store conventions", () => {
  it("variant titles and labels match the catalog sync and the storefront", () => {
    expect(variantTitle(0.125, "oz")).toBe("0.125oz")
    expect(variantTitle(1, "g")).toBe("1g")
    expect(variantTitle(1, "unit")).toBe("1 unit")
    expect(variantTitle(3, "unit")).toBe("3 units")
    expect(sizeLabel(0.125, "oz")).toBe("3.5 g")
    expect(sizeLabel(1, "oz")).toBe("1 oz")
    expect(sizeLabel(2, "oz")).toBe("2 oz")
    expect(sizeLabel(5, "unit")).toBe("5 units")
  })

  it("suggests the category, subcategory and tier from the packaging, with confidence", () => {
    const read = normaliseExtraction(cartExtraction(), 2)
    const category = suggestCategory(read, vocab())
    expect(category?.value.handle).toBe("vapes")
    expect(category?.confidence).toBeCloseTo(0.9, 1)
    const vapes = vocab().categories.find((c) => c.handle === "vapes")!
    expect(suggestSubcategory(read, vapes)?.value).toBe("cartridge")
    expect(suggestTier(read, vapes)?.value).toBe("cured-resin")
  })

  it("no category when the format is unknown", () => {
    const read = normaliseExtraction({ ...cartExtraction(), format: "unknown", format_confidence: 0 }, 2)
    expect(suggestCategory(read, vocab())).toBeNull()
  })

  it("matches an existing brand, and marks a brand the store does not have as new", () => {
    expect(matchBrand(normaliseExtraction(cartExtraction(), 2), vocab())).toMatchObject({ slug: "samplebrand", is_new: false })
    expect(matchBrand(normaliseExtraction(flowerExtraction(), 1), vocab())).toMatchObject({
      slug: "hilltop-testers",
      is_new: true,
    })
  })

  it("flower: printed 3.5 g becomes the 1/8 oz size; other usual sizes are offered unticked", () => {
    const plan = proposeSizes(normaliseExtraction(flowerExtraction(), 1), "flower")
    expect(plan.unit).toBe("oz")
    expect(plan.inventory_mode).toBe("by_denomination")
    expect(plan.options.filter((o) => o.selected).map((o) => o.title)).toEqual(["0.125oz"])
    expect(plan.options.map((o) => o.denomination)).toEqual([0.125, 0.25, 0.5, 1])
    expect(plan.net_weight).toBe(3.5)
  })

  it("packaged goods are sold per unit from a shared pool, with the package weight in metadata", () => {
    const plan = proposeSizes(normaliseExtraction(cartExtraction(), 2), "vapes")
    expect(plan).toMatchObject({ unit: "unit", inventory_mode: "shared", net_weight: 1, net_weight_unit: "g" })
    expect(plan.options.map((o) => [o.title, o.selected])).toEqual([
      ["1 unit", true],
      ["3 units", false],
      ["5 units", false],
    ])
  })

  it("a milligram amount on a label is potency, never a weight", () => {
    const plan = proposeSizes(normaliseExtraction(gummyExtraction(), 1), "edibles")
    expect(plan.net_weight).toBeNull()
    expect(plan.pack_size).toBe(10)
    expect(plan.notes.join(" ")).toMatch(/not a weight/)
  })

  it("titles are the strain or flavour name, title-cased from ALL CAPS; handles follow the catalog", () => {
    const read = normaliseExtraction(cartExtraction(), 2)
    const brand = matchBrand(read, vocab())
    expect(proposeTitle(read, brand)).toBe("Moon Melon")
    expect(titleCase("GG4 OG KUSH #5")).toBe("GG4 OG Kush #5")
    expect(titleCase("Mixed Case Stays")).toBe("Mixed Case Stays")
    expect(proposeHandle({ title: "Moon Melon", brand_slug: "samplebrand", size_text: "1g", subcategory: "cartridge" })).toBe(
      "samplebrand-1g-cartridge-moon-melon"
    )
    expect(uniqueHandle("a-b", new Set(["a-b", "a-b-2"]))).toBe("a-b-3")
  })

  it("finds duplicates by handle or by brand + similar name, not by name alone across brands", () => {
    const catalog = [
      { id: "p1", title: "Moon Melon", handle: "samplebrand-1g-cartridge-moon-melon", status: "published", thumbnail: null, brands: ["samplebrand"] },
      { id: "p2", title: "Moon Melon", handle: "other-moon-melon", status: "published", thumbnail: null, brands: ["other-brand"] },
    ]
    const sameHandle = findDuplicates({ title: "Moon Melon", handle: "samplebrand-1g-cartridge-moon-melon", brand_slug: "samplebrand" }, catalog)
    expect(sameHandle[0]).toMatchObject({ product_id: "p1", reason: "same_handle" })
    const byBrand = findDuplicates({ title: "Moon  Melon", handle: "new", brand_slug: "samplebrand" }, catalog)
    expect(byBrand.map((d) => d.product_id)).toEqual(["p1"])
    expect(findDuplicates({ title: "Sun Berry", handle: "new", brand_slug: "samplebrand" }, catalog)).toEqual([])
  })
})
