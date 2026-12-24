import { computeCompleteness, isPlaceholderZero } from "../completeness"
import { detectProductKind } from "../product-kind"
import { emptyLabState, type KindInfo } from "../types"

const flower: KindInfo = { kind: "percent", reason: "category Flower" }

describe("computeCompleteness", () => {
  it("scores 0 for a product with no profile", () => {
    const result = computeCompleteness(null, flower)
    expect(result.score).toBe(0)
    expect(result.missing).toEqual(["thc", "effects", "terpenes", "coa"])
  })

  it("counts each of potency, effects, terpenes and COA at 25", () => {
    const state = {
      ...emptyLabState(),
      thc_percentage: 22,
      effects: ["relaxed"],
      data_source: "manual" as const,
    }
    const result = computeCompleteness(state, flower)
    expect(result.score).toBe(50)
    expect(result.missing).toEqual(["terpenes", "coa"])
  })

  it("does not count the 0 left by the old import as potency", () => {
    const state = { ...emptyLabState(), thc_percentage: 0 }
    expect(isPlaceholderZero(state)).toBe(true)
    expect(computeCompleteness(state, flower).checks.potency).toBe(false)
  })

  it("counts a 0 that came with a COA", () => {
    const state = { ...emptyLabState(), thc_percentage: 0, coa_url: "https://x.example.com/a.pdf" }
    expect(isPlaceholderZero(state)).toBe(false)
    expect(computeCompleteness(state, flower).checks.potency).toBe(true)
  })

  it("counts coa only when the caller says the data is certificate-backed, never for a bare link", () => {
    const linked = { ...emptyLabState(), coa_url: "https://x.example.com/a.pdf", lab_tested_at: "2026-09-01", thc_percentage: 20 }
    expect(computeCompleteness(linked, flower).checks.coa).toBe(false)
    expect(computeCompleteness(linked, flower, { coaBacked: false }).missing).toContain("coa")
    expect(computeCompleteness(linked, flower, { coaBacked: true }).checks.coa).toBe(true)
  })

  it("does not count AI-suggested feelings as effects, and reports them separately", () => {
    const base = { ...emptyLabState(), effects: ["relaxed"] }
    const ai = computeCompleteness({ ...base, effects_source: "ai_suggested" }, flower)
    expect(ai.checks.effects).toBe(false)
    expect(ai.missing).toContain("effects")
    expect(ai.effects_ai_suggested).toBe(true)
    const staff = computeCompleteness({ ...base, effects_source: "staff" }, flower)
    expect(staff.checks.effects).toBe(true)
    expect(staff.effects_ai_suggested).toBe(false)
  })

  it("cannot reach 100 without certificate-backed data", () => {
    const state = { ...emptyLabState(), thc_percentage: 22, effects: ["relaxed"], terpenes: ["limonene"], coa_url: "https://x.example.com/a.pdf", data_source: "manual" as const }
    expect(computeCompleteness(state, flower).score).toBe(75)
    expect(computeCompleteness(state, flower, { coaBacked: true }).score).toBe(100)
  })

  it("reports non-consumables as not applicable", () => {
    const result = computeCompleteness(null, { kind: "none", reason: "category Merch" })
    expect(result.applicable).toBe(false)
    expect(result.missing).toEqual([])
  })

  it("counts mg potency", () => {
    const state = { ...emptyLabState(), thc_mg_total: 100, data_source: "manual" as const }
    expect(computeCompleteness(state, { kind: "mg", reason: "x" }).checks.potency).toBe(true)
  })
})

describe("detectProductKind", () => {
  it.each([
    [["Flower"], null, "percent"],
    [["Pre-Rolls"], "Baby Jeeter", "percent"],
    [["Vapes"], "Switch", "percent"],
    [["Extracts"], "Live Rosin Badder", "percent"],
    [["Edibles"], "Infused Gummies", "mg"],
    [["Edibles"], "Syrup", "mg"],
    [["Accessories"], "Starter Kit", "none"],
    [["Shirts"], null, "none"],
    [["Merch"], null, "none"],
    [[], "Tincture", "mg"],
    [[], "Mystery", "unknown"],
    [["Flower", "Edibles"], null, "unknown"],
  ])("%j / %s -> %s", (categories, productType, expected) => {
    expect(detectProductKind({ categories, productType }).kind).toBe(expected)
  })

  it("lets the category decide over product_type", () => {
    expect(detectProductKind({ categories: ["Edibles"], productType: "Live Rosin" }).kind).toBe("mg")
  })
})

describe("CBD-only potency counts on the Lab data page too", () => {
  it("cbd_percentage alone is potency, and a CBD zero without a lab record is a placeholder", () => {
    const base = emptyLabState()
    const kind = detectProductKind({ categories: ["Flower"], productType: null })
    expect(computeCompleteness({ ...base, cbd_percentage: 14 }, kind).checks.potency).toBe(true)
    expect(computeCompleteness({ ...base, cbd_mg_total: 50 }, kind).checks.potency).toBe(true)
    expect(isPlaceholderZero({ ...base, cbd_percentage: 0 })).toBe(true)
    expect(computeCompleteness({ ...base, cbd_percentage: 0 }, kind).checks.potency).toBe(false)
  })
})
