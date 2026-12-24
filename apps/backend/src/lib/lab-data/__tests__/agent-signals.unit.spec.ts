import { dataSourceAfterEdit } from "../agent-signals"
import { effectsNote, effectsSourceOf, isCoaBacked, isPlaceholderPotency } from "../agent-signals"
import { emptyLabState } from "../types"

const state = (over: Record<string, unknown> = {}) => ({ ...emptyLabState(), ...over }) as never
const meta = (over: Record<string, unknown> = {}) => ({ data_source: null, updated_by: null, lab_updated_at: null, ...over }) as never

describe("isCoaBacked", () => {
  it("is false for an empty profile", () => {
    expect(isCoaBacked({ state: state(), meta: meta(), appliedExtraction: false })).toBe(false)
  })
  it("is false for a bare link: a URL alone is not proof of a certificate", () => {
    expect(isCoaBacked({ state: state({ coa_url: "https://example.com/c.pdf" }), meta: meta(), appliedExtraction: false })).toBe(false)
  })
  it("is false for manual or bulk numbers with no link", () => {
    for (const data_source of ["manual", "bulk_upload"]) {
      expect(isCoaBacked({ state: state({ thc_percentage: 22 }), meta: meta({ data_source }), appliedExtraction: false })).toBe(false)
    }
  })
  it("is true when the data source is coa_ai, even with no public link", () => {
    expect(isCoaBacked({ state: state({ thc_percentage: 22 }), meta: meta({ data_source: "coa_ai" }), appliedExtraction: false })).toBe(true)
  })
  it("is true when a certificate reading was applied and no hand edit or bulk import came after", () => {
    expect(isCoaBacked({ state: state(), meta: meta({ data_source: null }), appliedExtraction: true })).toBe(true)
    expect(isCoaBacked({ state: state(), meta: meta({ data_source: "coa_ai" }), appliedExtraction: true })).toBe(true)
  })
  it("is false when the numbers were hand-edited or bulk-imported after a certificate reading was applied", () => {
    for (const data_source of ["manual", "bulk_upload"]) {
      expect(isCoaBacked({ state: state({ thc_percentage: 25 }), meta: meta({ data_source }), appliedExtraction: true })).toBe(false)
    }
  })
  it("is true when both the link and the test date are set and no hand edit or bulk import wrote last", () => {
    for (const data_source of [null, "coa_ai"]) {
      expect(
        isCoaBacked({ state: state({ coa_url: "https://example.com/c.pdf", lab_tested_at: "2026-09-01" }), meta: meta({ data_source }), appliedExtraction: false })
      ).toBe(true)
    }
  })
  it("is false when a hand edit or bulk import wrote the numbers, even with a link and a test date", () => {
    for (const data_source of ["manual", "bulk_upload"]) {
      expect(
        isCoaBacked({ state: state({ coa_url: "https://example.com/c.pdf", lab_tested_at: "2026-09-01", thc_percentage: 25 }), meta: meta({ data_source }), appliedExtraction: false })
      ).toBe(false)
    }
  })
  it("is false for a date without a link", () => {
    expect(isCoaBacked({ state: state({ lab_tested_at: "2026-09-01" }), meta: meta(), appliedExtraction: false })).toBe(false)
  })
  it("ignores a blank link", () => {
    expect(isCoaBacked({ state: state({ coa_url: "", lab_tested_at: "2026-09-01" }), meta: meta(), appliedExtraction: false })).toBe(false)
  })
})

describe("effects provenance", () => {
  it("defaults to staff when nothing is stored", () => {
    expect(effectsSourceOf(meta())).toBe("staff")
    expect(effectsSourceOf(meta({ effects_source: "" }))).toBe("staff")
    expect(effectsSourceOf(meta({ effects_source: "something-else" }))).toBe("staff")
  })
  it("keeps ai_suggested", () => {
    expect(effectsSourceOf(meta({ effects_source: "ai_suggested" }))).toBe("ai_suggested")
  })
  it("gives the storefront wording only for AI suggestions", () => {
    expect(effectsNote("ai_suggested")).toBe("Typical for this strain type. Not lab tested.")
    expect(effectsNote("staff")).toBeNull()
  })
})

describe("isPlaceholderPotency", () => {
  it("flags the zero the old import wrote", () => {
    expect(isPlaceholderPotency(state({ thc_percentage: 0 }), meta())).toBe(true)
  })
  it("does not flag a zero that came with a lab record", () => {
    expect(isPlaceholderPotency(state({ thc_percentage: 0, lab_tested_at: "2026-09-01" }), meta())).toBe(false)
    expect(isPlaceholderPotency(state({ thc_percentage: 0 }), meta({ data_source: "manual" }))).toBe(false)
  })
  it("does not flag real or missing potency", () => {
    expect(isPlaceholderPotency(state({ thc_percentage: 21.5 }), meta())).toBe(false)
    expect(isPlaceholderPotency(state(), meta())).toBe(false)
  })
})

describe("dataSourceAfterEdit", () => {
  it("keeps a certificate reading's provenance when only non-potency fields change (a terpene or strain type fix)", () => {
    for (const fields of [["terpenes"], ["strain_type"], ["effects"]] as const) {
      expect(dataSourceAfterEdit("coa_ai", "manual", [...fields])).toBe("coa_ai")
      expect(dataSourceAfterEdit("coa_ai", "bulk_upload", [...fields])).toBe("coa_ai")
    }
  })
  it("stamps the writer when any potency field changes", () => {
    for (const field of ["potency_unit", "thc_percentage", "cbd_percentage", "total_cannabinoids_percentage", "thc_mg_per_unit", "cbd_mg_per_unit", "thc_mg_total", "cbd_mg_total"] as const) {
      expect(dataSourceAfterEdit("coa_ai", "manual", [field])).toBe("manual")
    }
  })
  it("leaves a missing source missing on a non-potency edit", () => {
    expect(dataSourceAfterEdit(null, "manual", ["terpenes"])).toBeNull()
    expect(dataSourceAfterEdit(undefined, "bulk_upload", ["effects"])).toBeNull()
  })
})
