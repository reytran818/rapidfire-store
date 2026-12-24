import type { CatalogItem } from "../../data/catalog"
import { applyFilters, buildFacet, emptyFilters, parseFilters, serializeFilters } from "../catalog-filters"
import { isAdSafeLocation, safeLocation } from "../../tracking/sensitive"
import { FEELINGS, feelingRail } from "../feelings"

const item = (id: string, feelings: string[], extras = {}) => ({ id, feelings, brands: [], minPrice: 20, title: "Example", soldOut: false, ...extras } as unknown as CatalogItem)
const items = [item("a", ["relaxed", "pain", "aroused", "relaxed"]), item("b", ["energetic", "uplifted"], { soldOut: true }), item("c", ["body_high", "happy"])]

it("offers human-readable reviewed vocabulary only, counting each product once", () => {
  const options = buildFacet(items, emptyFilters(), "feeling")
  expect(options.map((o) => o.value)).toEqual(["body_high", "energetic", "happy", "relaxed", "uplifted"])
  expect(options.find((o) => o.value === "body_high")?.label).toBe("Body high")
  expect(options.find((o) => o.value === "relaxed")?.count).toBe(1)
})

it("never offers a feeling with zero results under the other filters", () => {
  const filters = { ...emptyFilters(), inStock: true, feeling: ["energetic"] }
  expect(buildFacet(items, filters, "feeling").map((o) => o.value)).not.toContain("energetic")
  expect(applyFilters(items, filters)).toEqual([])
  expect(applyFilters(items, { ...emptyFilters(), feeling: ["relaxed", "happy"] }).map((i) => i.id)).toEqual(["a", "c"])
})

it("round-trips URL feeling state and drops unknown or medical values", () => {
  const filters = parseFilters(new URLSearchParams("feeling=relaxed,pain,aroused&stock=1"))
  expect(filters.feeling).toEqual(["relaxed"])
  expect(parseFilters(new URLSearchParams(serializeFilters(filters)))).toEqual(filters)
})

it("builds a rail from positive counts only, with at most six feelings", () => {
  const rail = feelingRail(items)
  expect(rail.length).toBe(5)
  expect(rail.every((o) => o.count > 0)).toBe(true)
  expect(rail.map((o) => o.value)).not.toContain("pain")
  expect(feelingRail([])).toEqual([])
})

it("keeps feeling filter state out of advertising URLs", () => {
  expect(isAdSafeLocation("/us/store", "?feeling=relaxed")).toBe(false)
  expect(safeLocation("https://example.com", "/us/store", "?feeling=relaxed")).toBe("https://example.com/us/store")
})

it("limits a full feeling rail to six saved terms", () => {
  const catalog = [item("a", ["relaxed", "happy", "creative", "energetic", "sleepy", "calm", "social"])]
  expect(feelingRail(catalog)).toHaveLength(6)
})

describe("the ?feeling= chip path carries vocabulary feelings only", () => {
  const vocabulary = [
    "relaxed", "calm", "happy", "euphoric", "uplifted", "energetic", "creative", "focused", "motivated", "social",
    "talkative", "giggly", "sleepy", "sedated", "hungry", "tingly", "body_high", "head_high", "couch_lock",
  ]
  const hostile = [
    "RELAXED", "Relaxed", " relaxed", "relaxed ", "relaxed​", "-relaxed", "!relaxed", "~sleepy", "+sleepy", "не", "🚫",
    "body high", "body-high", "bodyhigh", "__proto__", "constructor", "toString", "hasOwnProperty", "relaxed|sleepy", "relaxed;pain",
    "pain", "aroused", "anxiety", "sexual", "wellness", "treatment", "<script>", "%00", "relaxed%2Csleepy", "'; drop table x; --",
  ]

  it("the public vocabulary is exactly the reviewed one", () => {
    expect([...FEELINGS]).toEqual(vocabulary)
  })

  it("a URL value outside the vocabulary never becomes filter state", () => {
    for (const value of hostile) {
      const params = new URLSearchParams()
      params.set("feeling", value)
      expect({ value, feeling: parseFilters(params).feeling }).toEqual({ value, feeling: [] })
    }
  })

  it("a list keeps only exact vocabulary values, and nothing else survives a round trip", () => {
    const params = new URLSearchParams()
    params.set("feeling", ["sleepy", ...hostile, "relaxed"].join(","))
    const filters = parseFilters(params)
    expect(filters.feeling).toEqual(["sleepy", "relaxed"])
    expect(parseFilters(new URLSearchParams(serializeFilters(filters))).feeling).toEqual(["sleepy", "relaxed"])
  })

  it("the home rail and the store chips offer only vocabulary values", () => {
    const dirty = [item("x", ["relaxed", "pain", "-sleepy", "не", "__proto__", "sleepy"])]
    expect(feelingRail(dirty).map((f) => f.value)).toEqual(["relaxed", "sleepy"])
    expect(buildFacet(dirty, emptyFilters(), "feeling").map((f) => f.value)).toEqual(["relaxed", "sleepy"])
  })
})
