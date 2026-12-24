import { emptyLabState, type KindInfo, type LabState } from "../types"
import { parseCoaUrl, parseIsoDate, validateLabInput } from "../validate"

const NOW = new Date("2026-10-11T12:00:00Z")
const flower: KindInfo = { kind: "percent", reason: "category Flower" }
const edible: KindInfo = { kind: "mg", reason: "category Edibles" }

function run(
  input: Record<string, unknown>,
  options: { kind?: KindInfo; current?: Partial<LabState> } = {}
) {
  return validateLabInput(input, {
    kind: options.kind ?? flower,
    current: { ...emptyLabState(), ...options.current },
    now: NOW,
  })
}

const codes = (issues: Array<{ code: string }>) => issues.map((i) => i.code)

describe("percentages", () => {
  it("accepts 0 to 100 with up to 2 decimals", () => {
    const result = run({ thc_percentage: "22.45", cbd_percentage: 0.5 })
    expect(result.errors).toEqual([])
    expect(result.patch).toMatchObject({ thc_percentage: 22.45, cbd_percentage: 0.5 })
  })

  it("accepts a trailing % sign", () => {
    expect(run({ thc_percentage: "24.1%" }).patch.thc_percentage).toBe(24.1)
  })

  it("rejects out of range values", () => {
    expect(codes(run({ thc_percentage: "101" }).errors)).toEqual(["percent_range"])
    expect(codes(run({ thc_percentage: "-1" }).errors)).toEqual(["percent_range"])
  })

  it("rejects more than 2 decimals", () => {
    expect(codes(run({ thc_percentage: "22.456" }).errors)).toEqual(["too_many_decimals"])
  })

  it("rejects text and explains ND", () => {
    const result = run({ thc_percentage: "ND" })
    expect(codes(result.errors)).toEqual(["invalid_number"])
    expect(result.errors[0].message).toMatch(/none was detected/)
    expect(codes(run({ thc_percentage: "abc" }).errors)).toEqual(["invalid_number"])
  })

  it("rejects comma decimals", () => {
    expect(run({ thc_percentage: "22,5" }).errors[0].message).toMatch(/dot/)
  })

  it("rejects THC + CBD above 100", () => {
    const result = run({ thc_percentage: "80", cbd_percentage: "30" })
    expect(codes(result.errors)).toEqual(["percent_sum"])
  })

  it("checks the sum against values already stored", () => {
    const result = run({ cbd_percentage: "30" }, { current: { thc_percentage: 80 } })
    expect(codes(result.errors)).toEqual(["percent_sum"])
  })

  it("warns when total cannabinoids is below THC + CBD", () => {
    const result = run({ thc_percentage: "20", cbd_percentage: "1", total_cannabinoids_percentage: "15" })
    expect(result.errors).toEqual([])
    expect(codes(result.warnings)).toContain("total_below_parts")
  })
})

describe("mg values", () => {
  it("accepts non-negative numbers", () => {
    const result = run({ thc_mg_per_unit: "10", thc_mg_total: "100" }, { kind: edible })
    expect(result.errors).toEqual([])
    expect(result.patch).toMatchObject({ thc_mg_per_unit: 10, thc_mg_total: 100, potency_unit: "mg" })
  })

  it("rejects negatives", () => {
    expect(codes(run({ thc_mg_total: "-5" }, { kind: edible }).errors)).toEqual(["mg_negative"])
  })

  it("rejects per-unit larger than total", () => {
    const result = run({ thc_mg_per_unit: "50", thc_mg_total: "10" }, { kind: edible })
    expect(codes(result.errors)).toEqual(["per_unit_exceeds_total"])
  })

  it("compares against the stored total when only per-unit is sent", () => {
    const result = run({ cbd_mg_per_unit: "20" }, { kind: edible, current: { cbd_mg_total: 10 } })
    expect(codes(result.errors)).toEqual(["per_unit_exceeds_total"])
  })

  it("allows mg values above 100 (they are not percentages)", () => {
    expect(run({ thc_mg_total: "500" }, { kind: edible }).errors).toEqual([])
  })
})

describe("potency unit", () => {
  it("infers percent when only percent columns are filled and no unit is stored", () => {
    expect(run({ thc_percentage: "20" }).patch.potency_unit).toBe("percent")
  })

  it("never overrides a stored unit", () => {
    expect(run({ thc_percentage: "20" }, { current: { potency_unit: "mg" } }).patch.potency_unit).toBeUndefined()
  })

  it("asks for a unit when both families are filled", () => {
    const result = run({ thc_percentage: "20", thc_mg_total: "100" })
    expect(codes(result.errors)).toEqual(["unit_ambiguous"])
  })

  it("accepts synonyms", () => {
    expect(run({ potency_unit: "%" }).patch.potency_unit).toBe("percent")
    expect(run({ potency_unit: "Milligrams" }).patch.potency_unit).toBe("mg")
    expect(codes(run({ potency_unit: "grams" }).errors)).toEqual(["invalid_unit"])
  })

  it("warns, but does not fail, when the category looks inconsistent", () => {
    const mgOnFlower = run({ thc_mg_total: "100" })
    expect(mgOnFlower.errors).toEqual([])
    expect(codes(mgOnFlower.warnings)).toContain("category_unit_mismatch")

    const percentOnEdible = run({ thc_percentage: "5" }, { kind: edible })
    expect(percentOnEdible.errors).toEqual([])
    expect(codes(percentOnEdible.warnings)).toContain("category_unit_mismatch")
  })

  it("warns when a no-potency category receives potency", () => {
    const result = run({ thc_percentage: "5" }, { kind: { kind: "none", reason: "category Merch" } })
    expect(codes(result.warnings)).toContain("category_no_potency")
  })

  it("warns when unit and filled columns disagree", () => {
    const result = run({ potency_unit: "percent", thc_mg_total: "10" })
    expect(codes(result.warnings)).toContain("unit_fields_mismatch")
  })
})

describe("empty cells and CLEAR", () => {
  it("treats empty and whitespace cells as no change", () => {
    const result = run({ thc_percentage: "", cbd_percentage: "   ", effects: undefined })
    expect(result.patch).toEqual({})
    expect(result.errors).toEqual([])
  })

  it("treats CLEAR (any case) and null as erase", () => {
    const result = run({ thc_percentage: "CLEAR", effects: "clear", coa_url: null })
    expect(result.patch).toEqual({ thc_percentage: null, effects: null, coa_url: null })
    expect(result.errors).toEqual([])
  })

  it("does not infer a unit from cleared fields", () => {
    expect(run({ thc_percentage: "CLEAR" }).patch.potency_unit).toBeUndefined()
  })

  it("skips validation of cross-field rules for cleared values", () => {
    const result = run({ thc_percentage: "CLEAR" }, { current: { cbd_percentage: 99.5, thc_percentage: 20 } })
    expect(result.errors).toEqual([])
  })
})

describe("effects and terpenes", () => {
  it("normalises, dedupes and flags unknown terms", () => {
    const result = run({ effects: "Uplifting; relaxed; relaxed; zesty", terpenes: "Limonene, Beta-Myrcene" })
    expect(result.patch.effects).toEqual(["uplifted", "relaxed", "zesty"])
    expect(result.patch.terpenes).toEqual(["limonene", "myrcene"])
    expect(result.errors).toEqual([])
    expect(result.warnings.filter((w) => w.code === "unknown_term")).toHaveLength(1)
  })

  it("accepts arrays from the API", () => {
    expect(run({ effects: ["Happy", "Focused"] }).patch.effects).toEqual(["happy", "focused"])
  })

  it("rejects absurdly long lists", () => {
    const many = Array.from({ length: 25 }, (_, i) => `term${i}`).join(";")
    expect(codes(run({ effects: many }).errors)).toEqual(["too_many_terms"])
  })
})

describe("strain type", () => {
  it("normalises loose values with a note", () => {
    const result = run({ strain_type: "Indica-Leaning" })
    expect(result.patch.strain_type).toBe("indica")
    expect(codes(result.warnings)).toContain("normalised")
  })

  it("accepts canonical values without a note", () => {
    const result = run({ strain_type: "hybrid" })
    expect(result.patch.strain_type).toBe("hybrid")
    expect(result.warnings).toEqual([])
  })

  it("rejects anything else", () => {
    expect(codes(run({ strain_type: "purple" }).errors)).toEqual(["invalid_strain_type"])
  })
})

describe("coa_url", () => {
  it("requires https", () => {
    expect(parseCoaUrl("https://labs.example.com/coa/123.pdf")).toMatchObject({ ok: true })
    expect(parseCoaUrl("http://labs.example.com/coa.pdf")).toMatchObject({ ok: false, code: "url_not_https" })
    expect(parseCoaUrl("javascript:alert(1)")).toMatchObject({ ok: false })
    expect(parseCoaUrl("labs.example.com/coa.pdf")).toMatchObject({ ok: false })
  })

  it("rejects embedded credentials and bare hosts", () => {
    expect(parseCoaUrl("https://user:pw@labs.example.com/x")).toMatchObject({ ok: false })
    expect(parseCoaUrl("https://localhost/x")).toMatchObject({ ok: false })
  })

  it("keeps the url exactly as typed", () => {
    expect(parseCoaUrl("https://labs.example.com")).toEqual({ ok: true, value: "https://labs.example.com" })
  })
})

describe("lab_tested_at", () => {
  it("accepts ISO dates and ISO datetimes", () => {
    expect(parseIsoDate("2026-03-15", NOW)).toEqual({ ok: true, value: "2026-03-15" })
    expect(parseIsoDate("2026-03-15T10:30:00Z", NOW)).toEqual({ ok: true, value: "2026-03-15" })
  })

  it("accepts today but not the future", () => {
    expect(parseIsoDate("2026-10-11", NOW)).toMatchObject({ ok: true })
    expect(parseIsoDate("2026-10-12", NOW)).toMatchObject({ ok: false, code: "date_in_future" })
  })

  it("rejects non-ISO and impossible dates", () => {
    expect(parseIsoDate("3/15/2026", NOW)).toMatchObject({ ok: false, code: "invalid_date" })
    expect(parseIsoDate("2026-02-30", NOW)).toMatchObject({ ok: false })
    expect(parseIsoDate("1999-01-01", NOW)).toMatchObject({ ok: false, code: "date_too_old" })
  })

  it("reads Date objects from spreadsheets in UTC", () => {
    expect(parseIsoDate(new Date("2026-03-15T00:00:00Z"), NOW)).toEqual({ ok: true, value: "2026-03-15" })
  })
})

describe("text fields", () => {
  it("trims and collapses whitespace, rejects long values", () => {
    expect(run({ lab_name: "  Sample   Lab  " }).patch.lab_name).toBe("Sample Lab")
    expect(codes(run({ lab_name: "x".repeat(200) }).errors)).toEqual(["text_too_long"])
  })

  it("reads numeric batch ids as text", () => {
    expect(run({ lab_batch_id: 12345 }).patch.lab_batch_id).toBe("12345")
  })
})

describe("never inventing values", () => {
  it("produces a patch only from supplied cells", () => {
    const result = run({ thc_percentage: "22" })
    expect(Object.keys(result.patch).sort()).toEqual(["potency_unit", "thc_percentage"])
  })
})
