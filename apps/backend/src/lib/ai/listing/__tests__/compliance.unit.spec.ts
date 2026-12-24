import {
  checkCopy,
  checkTitle,
  cleanModelCopy,
  hasBlock,
  maskNames,
  photoWarnings,
  sanitiseCopy,
  withoutTitle,
  type CheckContext,
  type RuleId,
} from "../compliance"
import { normaliseExtraction } from "../normalise"
import { cartExtraction, gummyExtraction } from "./fixtures"

const facts = { title: "Moon Melon", brand: "SampleBrand", format: "vape cartridge", sizes: ["1 g"], package_size: "1 g", strain_type: "hybrid" }
const ctx = (over: Partial<CheckContext> = {}): CheckContext => ({
  facts,
  // Catalog names that already exist; the title is masked once, separately.
  names: ["SampleBrand"],
  title: "Moon Melon",
  source: "model",
  ...over,
})

const rules = (text: string, c = ctx()) => checkCopy(text, "description", c).map((v) => v.rule)

describe("compliance checker: every rule", () => {
  const cases: Array<[RuleId, string]> = [
    ["health_claim", "It helps with sleep."],
    ["health_claim", "A calming choice for stress."],
    ["effect_claim", "Expect a relaxing, euphoric feel."],
    ["effect_claim", "A heady body high."],
    ["strain_type_effect", "A hybrid for the evening."],
    ["potency_claim", "A potent cartridge."],
    ["potency_claim", "It tests at 86.4% THC."],
    ["potency_claim", "Each piece has 10mg."],
    ["child_appeal", "A sweet, fruity treat."],
    ["child_appeal", "Fun for the party."],
    ["child_appeal", "Bright flavour notes."],
    ["other_brand", "Inspired by Skittles."],
    ["superlative", "The best cartridge around."],
    ["superlative", "Perfect for any time."],
    ["price_or_deal", "Free with any order."],
    ["price_or_deal", "Our most popular pick, on sale."],
    ["delivery_or_stock", "Same-day delivery."],
    ["age_rule", "For adults 21+ only."],
    ["quality_claim", "Lab-tested and organic."],
    ["quality_claim", "Premium indoor craft."],
    ["origin_claim", "Grown in Humboldt."],
    ["formatting", "A cartridge — with style!"],
  ]
  it.each(cases)("%s: %s", (rule, text) => {
    expect(rules(text)).toContain(rule)
  })

  it("blocks the never-allowed rules and only flags the ones a label can back", () => {
    const block = checkCopy("It helps with sleep.", "description", ctx())
    expect(block[0].severity).toBe("block")
    const flag = checkCopy("Grown indoor.", "description", ctx())
    expect(flag.every((v) => v.severity === "flag")).toBe(true)
    expect(hasBlock(flag)).toBe(false)
  })

  it("passes clean, factual copy", () => {
    const text = "Moon Melon is a vape cartridge from SampleBrand, listed as a hybrid. Each cartridge holds 1 g."
    expect(checkCopy(text, "description", ctx())).toEqual([])
  })

  it("masks a title that passed its own check once: a candy word in the name is allowed once as a name", () => {
    const c = ctx({ title: "Watermelon Candy Rain", facts: { ...facts, title: "Watermelon Candy Rain" } })
    expect(checkCopy("Watermelon Candy Rain is a vape cartridge from SampleBrand.", "description", c)).toEqual([])
    expect(maskNames("Watermelon Candy Rain is here", [], "Watermelon Candy Rain")).toBe("NAME is here")
    // Outside the title the same word is still caught.
    expect(rules("Watermelon Candy Rain tastes like candy.", c)).toContain("child_appeal")
    // Repeating the name is not "once".
    expect(rules("Watermelon Candy Rain is a cartridge. Watermelon Candy Rain is from SampleBrand.", c)).toContain("child_appeal")
  })

  it("allows CBD only for a CBD strain type", () => {
    expect(rules("A CBD cartridge.")).toContain("potency_claim")
    expect(rules("A CBD cartridge.", ctx({ cbd_type: true }))).not.toContain("potency_claim")
  })

  it("flags length over 90 words and long subtitles / alt text", () => {
    const long = Array.from({ length: 95 }, () => "cartridge").join(" ")
    expect(rules(long)).toContain("length")
    expect(checkCopy("x".repeat(81), "subtitle", ctx()).map((v) => v.rule)).toContain("length")
    expect(checkCopy("x".repeat(126), "alt_text", ctx()).map((v) => v.rule)).toContain("length")
  })

  it("sanitises what can be fixed without changing meaning", () => {
    expect(sanitiseCopy("A cartridge — from SampleBrand!")).toBe("A cartridge, from SampleBrand.")
    expect(sanitiseCopy("**Bold** text")).toBe("Bold text")
  })

  it("cuts every violating sentence from model copy and reports it", () => {
    const raw = "Moon Melon is a vape cartridge from SampleBrand. It is very potent and relaxing. Each cartridge holds 1 g."
    const cleaned = cleanModelCopy(raw, "description", ctx(), "fallback")
    expect(cleaned.text).toBe("Moon Melon is a vape cartridge from SampleBrand. Each cartridge holds 1 g.")
    expect(cleaned.removed).toHaveLength(1)
    expect(cleaned.removed[0].violations.map((v) => v.rule)).toEqual(expect.arrayContaining(["potency_claim", "effect_claim"]))
    expect(cleaned.violations).toEqual([])
  })

  it("falls back to the plain facts sentence when too little survives", () => {
    const cleaned = cleanModelCopy("The best, most potent cart.", "description", ctx(), "Moon Melon is a vape cartridge from SampleBrand.")
    expect(cleaned.fallback_used).toBe(true)
    expect(cleaned.text).toBe("Moon Melon is a vape cartridge from SampleBrand.")
  })
})

describe("photo compliance warnings (never blocks)", () => {
  it("flags under-21 appeal, a missing government warning and unverified package potency", () => {
    const warnings = photoWarnings(normaliseExtraction(gummyExtraction(), 1))
    const codes = warnings.map((w) => w.code)
    expect(codes).toEqual(
      expect.arrayContaining(["under_21_appeal", "government_warning_missing", "universal_symbol_unclear", "package_potency_unverified"])
    )
    expect(warnings.find((w) => w.code === "under_21_appeal")?.severity).toBe("warning")
  })

  it("flags a missing universal symbol and an unreadable label", () => {
    const out = cartExtraction()
    out.universal_symbol = { status: "not_visible", image: 0 }
    out.photos = out.photos.map((p) => ({ ...p, label_legibility: "unreadable" as const }))
    const codes = photoWarnings(normaliseExtraction(out, 2)).map((w) => w.code)
    expect(codes).toContain("universal_symbol_missing")
    expect(codes).toContain("label_unreadable")
  })

  it("says so when the photos are not product packaging, or show several products", () => {
    expect(photoWarnings(normaliseExtraction({ ...cartExtraction(), is_cannabis_product_packaging: false }, 2))[0].code).toBe(
      "not_product_packaging"
    )
    expect(photoWarnings(normaliseExtraction({ ...cartExtraction(), multiple_products: true }, 2)).map((w) => w.code)).toContain(
      "multiple_products"
    )
  })

  it("a clean package has no warnings beyond the potency note", () => {
    const codes = photoWarnings(normaliseExtraction(cartExtraction(), 2)).filter((w) => w.severity === "warning")
    expect(codes).toEqual([])
  })
})

describe("the title gets its own check and does not escape the gate", () => {
  const BAD = "Sleepy Relief Calming Gummies 100mg THC Best"

  it("refuses the reviewer's title with the full rule set", () => {
    const v = checkTitle(BAD, { names: ["Acme"] })
    expect(hasBlock(v)).toBe(true)
    expect(v.filter((x) => x.severity === "block").map((x) => x.rule)).toEqual(
      expect.arrayContaining(["health_claim", "potency_claim", "superlative"])
    )
  })

  it('"<title> is a gummy from Acme." does not get past the gate', () => {
    // The title is never masked just for being the title, and its numbers ground nothing.
    const facts = { title: BAD, brand: "Acme", format: "gummy", sizes: [] }
    const c: CheckContext = { facts, names: ["Acme"], title: null, source: "staff" }
    const v = checkCopy(`${BAD} is a gummy from Acme.`, "description", c)
    expect(hasBlock(v)).toBe(true)
    expect(v.map((x) => x.rule)).toEqual(expect.arrayContaining(["health_claim", "potency_claim", "superlative"]))
  })

  it("a title's numbers never ground the copy", () => {
    const facts = { title: "Gelato 41", brand: "SampleBrand", format: "flower", sizes: ["3.5 g"] }
    const c: CheckContext = { facts, names: ["SampleBrand"], title: "Gelato 41", source: "model" }
    expect(checkCopy("Gelato 41 is a flower from SampleBrand.", "description", c)).toEqual([])
    const v = checkCopy("Gelato 41 comes in 41 jars.", "description", c)
    expect(v).toContainEqual(expect.objectContaining({ rule: "ungrounded_number", match: "41", severity: "block" }))
    expect(withoutTitle({ title: "X 100", staff_title: "Y", current_title: "Z", sizes: ["1 g"] })).toEqual({ sizes: ["1 g"] })
  })

  it("lets a candy-sounding or branded strain name through as a flag (stated once, staff confirm), never a claim", () => {
    const nerds = checkTitle("Purple Nerds", { names: [] })
    expect(hasBlock(nerds)).toBe(false)
    expect(nerds).toContainEqual(expect.objectContaining({ rule: "other_brand", severity: "flag" }))
    expect(hasBlock(checkTitle("Candy Fumez", { names: [] }))).toBe(false)
    expect(checkTitle("Moon Melon", { names: [] })).toEqual([])
    // Claims and youth framing in a name are still blocks.
    expect(hasBlock(checkTitle("Kids Party Pack", { names: [] }))).toBe(true)
    expect(hasBlock(checkTitle("Night Time Relief", { names: [] }))).toBe(true)
    expect(hasBlock(checkTitle("Gelato!", { names: [] }))).toBe(true)
  })

  it("masks only catalog names that already exist, and the title once", () => {
    // An existing brand is masked everywhere.
    expect(checkTitle("Sweet Leaf Kush", { names: ["Sweet Leaf"] })).toEqual([])
    expect(maskNames("Purple Nerds by Acme. Purple Nerds again.", ["Acme"], "Purple Nerds")).toBe("NAME by NAME. Purple Nerds again.")
  })
})
