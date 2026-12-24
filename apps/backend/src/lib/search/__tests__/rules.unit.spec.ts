import { parseRules } from "../rules"
import { fixtureSnapshot } from "./fixtures"

const vocab = fixtureSnapshot().vocab

describe("parseRules: prices", () => {
  it.each([
    ["indica under $40", null, 40],
    ["flower below 25", null, 25],
    ["vapes less than $30", null, 30],
    ["gummies up to 20 dollars", null, 20],
    ["edibles $15 or less", null, 15],
    ["pre-rolls over $50", 50, null],
    ["flower at least 30", 30, null],
    ["flower between $20 and $40", 20, 40],
    ["flower $20-$40", 20, 40],
    ["flower around $40", 32, 48],
    ["vapes $30", null, 30],
  ])("%s -> min %s max %s", (q, min, max) => {
    const r = parseRules(q, vocab)
    expect(r.filters.price_min).toBe(min)
    expect(r.filters.price_max).toBe(max)
  })

  it("does not read a size or a milligram figure as a price", () => {
    const r = parseRules("edibles 10mg under 3.5g", vocab)
    expect(r.filters.price_max).toBeNull()
    expect(r.filters.text).toBe("10mg")
    expect(r.filters.sizes).toEqual(["3.5g"])
  })
})

describe("parseRules: sizes and synonyms", () => {
  it.each([
    ["eighth", ["3.5g"]],
    ["an eighth of flower", ["3.5g"]],
    ["3.5 g flower", ["3.5g"]],
    ["1/8 oz", ["3.5g"]],
    ["quarter", ["7g"]],
    ["quarter oz", ["7g"]],
    ["half", ["14g"]],
    ["half oz", ["14g"]],
    ["half ounce", ["14g"]],
    ["half gram", ["0.5g"]],
    ["zip", ["28g"]],
    ["1 oz", ["28g"]],
    ["oz", ["28g"]],
    ["2 oz", ["56g"]],
    ["7g", ["7g"]],
    ["quarter pound", ["112g"]],
  ])("%s -> %j", (q, sizes) => {
    expect(parseRules(q, vocab).filters.sizes).toEqual(sizes)
  })

  it.each([
    ["carts", ["vapes"], []],
    ["vape pens", ["vapes"], []],
    ["pre roll", ["pre-rolls"], []],
    ["pre-rolls", ["pre-rolls"], []],
    ["joints", ["pre-rolls"], []],
    ["edibles", ["edibles"], []],
    ["gummies", ["edibles"], ["gummy"]],
    ["chocolates", ["edibles"], ["chocolate"]],
    ["disposables", ["vapes"], ["disposable"]],
    ["cartridges", ["vapes"], ["cartridge"]],
    ["live rosin", ["extracts"], ["live-rosin"]],
  ])("%s -> categories %j subcategories %j", (q, categories, subcategories) => {
    const r = parseRules(q, vocab)
    expect(r.filters.categories).toEqual(categories)
    expect(r.filters.subcategories).toEqual(subcategories)
  })

  it("combines everything it can read and leaves the rest as text", () => {
    const r = parseRules("blue dream indica flower under $40 eighth", vocab)
    expect(r.filters).toMatchObject({
      categories: ["flower"],
      strain_types: ["indica"],
      sizes: ["3.5g"],
      price_max: 40,
      text: "blue dream",
    })
    expect(r.extracted).toBe(true)
    expect(r.needs_model).toBe(false)
  })

  it("reads tiers and, next to other filters, brands", () => {
    const r = parseRules("aaa flower", vocab)
    expect(r.filters.tiers).toEqual(["aaa"])
    const b = parseRules("jeeter pre rolls under 50", vocab)
    expect(b.filters.brands).toEqual(["jeeter"])
    expect(b.filters.categories).toEqual(["pre-rolls"])
    // a brand on its own is a name search, not a filter
    const alone = parseRules("jeeter", vocab)
    expect(alone.filters.brands).toEqual([])
    expect(alone.filters.text).toBe("jeeter")
    expect(alone.extracted).toBe(false)
  })

  it("only extracts values the catalog has", () => {
    // no cbd strain and no shirts category in the fixture
    expect(parseRules("cbd", vocab).filters.strain_types).toEqual([])
    expect(parseRules("cbd", vocab).filters.text).toBe("cbd")
    expect(parseRules("shirts", vocab).filters.categories).toEqual([])
  })
})

describe("parseRules: sort, stock, similar, effects", () => {
  it("maps cheap / popular / newest words to sorts", () => {
    expect(parseRules("cheapest gummies", vocab).filters.sort).toBe("price_asc")
    expect(parseRules("best sellers", vocab).filters.sort).toBe("popular")
    expect(parseRules("new arrivals vapes", vocab).filters.sort).toBe("newest")
  })

  it("treats strong as a potency request, never as a filter", () => {
    const r = parseRules("strong vape", vocab)
    expect(r.potency_intent).toBe(true)
    expect(r.sort_candidates).toEqual(["potency"])
    expect(r.filters.categories).toEqual(["vapes"])
    expect(parseRules("high THC flower", vocab).potency_intent).toBe(true)
  })

  it("sets effect words aside instead of mapping them", () => {
    const r = parseRules("gummies for sleep", vocab)
    expect(r.unmapped).toEqual(["sleep"])
    expect(r.filters.text).toBe("")
    expect(r.needs_model).toBe(false)
  })

  it("reads 'like X but cheaper'", () => {
    const r = parseRules("something like wedding cake but cheaper", vocab)
    expect(r.similar_text).toBe("wedding cake")
    expect(r.cheaper).toBe(true)
    expect(r.extracted).toBe(true)
    expect(r.needs_model).toBe(false)
  })

  it("reads in-stock", () => {
    expect(parseRules("flower in stock", vocab).filters.in_stock).toBe(true)
  })

  it("asks for the model only for requests the rules cannot read", () => {
    expect(parseRules("pre-rolls for a party", vocab).needs_model).toBe(true)
    expect(parseRules("something to share with friends", vocab).needs_model).toBe(true)
    expect(parseRules("wedding cake", vocab).needs_model).toBe(false)
    expect(parseRules("wedng cake", vocab).needs_model).toBe(false)
    expect(parseRules("indica under $40", vocab).needs_model).toBe(false)
  })

  it("keeps occasion words out of the searched text", () => {
    expect(parseRules("pre-rolls for a party", vocab).filters.text).toBe("")
  })
})
