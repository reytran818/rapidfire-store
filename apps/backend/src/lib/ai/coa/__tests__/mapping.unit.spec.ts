import { mapExtraction, mapTerpenes, chooseUnit, isKnownLabHost, knownLabDomains, type Proposal } from "../mapping"
import { normaliseOutput } from "../normalise"
import { buildPreview } from "../preview"
import {
  EDIBLE_KIND,
  NOW,
  date,
  edibleOutput,
  emptyOutput,
  flowerOutput,
  m,
  passAll,
  product,
  text,
  withPotency,
} from "./fixtures"

const byField = (proposals: Proposal[]) => Object.fromEntries(proposals.map((p) => [p.field, p]))

describe("unit mapping: percent vs mg", () => {
  it("maps a flower COA onto the percent fields, from the printed totals", () => {
    const result = mapExtraction(normaliseOutput(flowerOutput()), product(), { now: NOW })
    const fields = byField(result.proposals)
    expect(result.unit).toBe("percent")
    expect(fields.potency_unit.value).toBe("percent")
    expect(fields.thc_percentage).toMatchObject({ value: 24.62, source: "Total THC (%)", page: 1, preselect: true })
    expect(fields.cbd_percentage).toMatchObject({ value: 0.06, source: "Total CBD (%)" })
    expect(fields.total_cannabinoids_percentage.value).toBe(29.41)
    expect(fields.thc_mg_per_unit).toBeUndefined()
    expect(fields.thc_mg_total).toBeUndefined()
  })

  it("maps an edible COA onto mg per unit and per package", () => {
    const result = mapExtraction(normaliseOutput(edibleOutput()), product({ title: "Watermelon Gummies", kind: EDIBLE_KIND }), { now: NOW })
    const fields = byField(result.proposals)
    expect(result.unit).toBe("mg")
    expect(fields.potency_unit.value).toBe("mg")
    expect(fields.thc_mg_per_unit).toMatchObject({ value: 9.92, source: "Total THC (mg per unit)" })
    expect(fields.thc_mg_total).toMatchObject({ value: 99.2, source: "Total THC (mg per package)" })
    expect(fields.thc_percentage).toBeUndefined()
  })

  it("lets the product category win over the COA columns", () => {
    // A gummy product whose COA also prints a percent column: mg fields only.
    const extraction = normaliseOutput({ ...edibleOutput(), sample_category: "unknown" })
    expect(chooseUnit(extraction, EDIBLE_KIND).unit).toBe("mg")
    expect(chooseUnit(extraction, { kind: "unknown", reason: "" }).unit).toBe(null)
    expect(chooseUnit(normaliseOutput(flowerOutput()), { kind: "unknown", reason: "" }).unit).toBe("percent")
  })

  it("does not propose a potency unit the product already has", () => {
    const result = mapExtraction(normaliseOutput(flowerOutput()), product({ state: { potency_unit: "percent" } }), { now: NOW })
    expect(byField(result.proposals).potency_unit).toBeUndefined()
  })

  it("never converts mg/g into percent", () => {
    const output = withPotency(
      withPotency({ ...emptyOutput(), sample_category: "flower" }, "total_thc", "Total THC", [m("246.2", "mg/g", "mg_per_g")]),
      "thca",
      "THCa",
      [m("271.0", "mg/g", "mg_per_g")]
    )
    const result = mapExtraction(normaliseOutput(output), product(), { now: NOW })
    expect(byField(result.proposals).thc_percentage).toBeUndefined()
    expect(result.warnings.map((w) => w.message).join(" ")).toMatch(/mg\/g only/)
  })

  it("never derives per-unit mg from per-gram values", () => {
    const output = withPotency({ ...emptyOutput(), sample_category: "edible" }, "total_thc", "Total THC", [m("3.1", "mg/g", "mg_per_g")])
    const result = mapExtraction(normaliseOutput(output), product({ kind: EDIBLE_KIND }), { now: NOW })
    expect(byField(result.proposals).thc_mg_per_unit).toBeUndefined()
    expect(byField(result.proposals).thc_mg_total).toBeUndefined()
  })
})

describe("total THC is never derived", () => {
  it("treats an unqualified THC row beside THCa as an unticked fallback with the no-total note", () => {
    let output = withPotency({ ...emptyOutput(), sample_category: "flower" }, "thca", "THCa", [m("27.00", "%", "percent")])
    output = withPotency(output, "thc", "THC", [m("0.60", "%", "percent")])
    const result = mapExtraction(normaliseOutput(output), product(), { now: NOW })
    const thc = byField(result.proposals).thc_percentage
    expect(thc.value).toBe(0.6)
    expect(thc.preselect).toBe(false)
    expect(thc.notes.join(" ")).toMatch(/no total row/)
  })
  it("uses Δ9-THC only as an unticked fallback when no total is printed, and never computes THCa x 0.877", () => {
    let output = withPotency({ ...emptyOutput(), sample_category: "flower" }, "thca", "THCa", [m("27.10", "%", "percent")])
    output = withPotency(output, "delta9_thc", "Δ9-THC", [m("0.85", "%", "percent")])
    const result = mapExtraction(normaliseOutput(output), product(), { now: NOW })
    const thc = byField(result.proposals).thc_percentage
    expect(thc.value).toBe(0.85)
    expect(thc.preselect).toBe(false)
    expect(thc.notes.join(" ")).toMatch(/no Total THC/)
    // 27.10 * 0.877 + 0.85 = 24.62 must never appear.
    expect(result.proposals.some((p) => p.value === 24.62 || p.value === 24.6)).toBe(false)
  })

  it("stops at a printed ND total and proposes nothing (ND is not 0)", () => {
    let output = withPotency({ ...emptyOutput(), sample_category: "flower" }, "total_thc", "Total THC", [m("ND", "%", "percent")])
    output = withPotency(output, "delta9_thc", "Δ9-THC", [m("0.30", "%", "percent")])
    const result = mapExtraction(normaliseOutput(output), product(), { now: NOW })
    expect(byField(result.proposals).thc_percentage).toBeUndefined()
    expect(result.warnings.some((w) => /printed as "ND"/.test(w.message))).toBe(true)
  })

  it("rounds a 3-decimal value to the 2 decimals the store keeps, with a note", () => {
    const output = withPotency({ ...emptyOutput(), sample_category: "flower" }, "total_thc", "Total THC", [m("24.135", "%", "percent")])
    const thc = byField(mapExtraction(normaliseOutput(output), product(), { now: NOW }).proposals).thc_percentage
    expect(thc.value).toBe(24.14)
    expect(thc.as_printed).toBe("24.135 %")
    expect(thc.notes.join(" ")).toMatch(/2 decimals/)
  })

  it("does not tick a low-confidence value", () => {
    const output = withPotency({ ...emptyOutput(), sample_category: "flower" }, "total_thc", "Total THC", [m("24.62", "%", "percent", 1, 0.55)])
    const thc = byField(mapExtraction(normaliseOutput(output), product(), { now: NOW }).proposals).thc_percentage
    expect(thc.preselect).toBe(false)
  })
})

describe("terpene vocabulary mapping", () => {
  it("maps printed names onto the controlled vocabulary, strongest first, detected only", () => {
    const extraction = normaliseOutput(flowerOutput())
    const terps = mapTerpenes(extraction.terpenes)
    expect(terps.terms).toEqual(["caryophyllene", "myrcene", "limonene"])
    expect(terps.unknown).toEqual(["Caryophyllene Oxide"])
    expect(terps.not_detected).toBe(1)
  })

  it("proposes the list with the as-printed rows and notes the unknown names", () => {
    const result = mapExtraction(normaliseOutput(flowerOutput()), product(), { now: NOW })
    const terps = byField(result.proposals).terpenes
    expect(terps.value).toEqual(["caryophyllene", "myrcene", "limonene"])
    expect(terps.as_printed).toContain("β-Myrcene 0.412 %")
    expect(terps.notes.join(" ")).toMatch(/Caryophyllene Oxide/)
    expect(terps.page).toBe(3)
  })

  it("caps the list and reports what was left out", () => {
    const names = ["Myrcene", "Limonene", "Caryophyllene", "Linalool", "Humulene", "Terpinolene", "Ocimene", "Bisabolol", "Valencene", "Nerolidol", "Guaiol", "Camphene"]
    const terpenes = names.map((name, i) => ({
      name, value: 1 - i * 0.05, qualifier: null, as_printed: String(1 - i * 0.05), unit: "%", basis: "percent" as const, page: 2, confidence: 0.9,
    }))
    const result = mapTerpenes(terpenes, 10)
    expect(result.terms).toHaveLength(10)
    expect(result.dropped).toEqual(["guaiol", "camphene"])
  })

  it("never proposes effects or strain type", () => {
    const result = mapExtraction(normaliseOutput(flowerOutput()), product(), { now: NOW })
    expect(result.proposals.map((p) => p.field)).not.toEqual(expect.arrayContaining(["effects"]))
    expect(result.proposals.map((p) => p.field)).not.toContain("strain_type")
  })
})

describe("warnings", () => {
  const codes = (output = flowerOutput(), ctx = product(), now = NOW) =>
    mapExtraction(normaliseOutput(output), ctx, { now }).warnings

  it("flags a failed safety panel as critical", () => {
    const output = flowerOutput()
    output.safety.pesticides = { result: "fail", result_as_printed: "FAIL", page: 4, confidence: 0.97 }
    const warnings = codes(output)
    const failed = warnings.find((w) => w.code === "panel_failed")
    expect(failed).toMatchObject({ severity: "critical", page: 4 })
    expect(failed?.message).toMatch(/Pesticides/)
  })

  it("flags a certificate older than 12 months", () => {
    const output = { ...flowerOutput(), date_tested: date("09/01/2025", "2025-09-01") }
    expect(codes(output).some((w) => w.code === "coa_stale")).toBe(true)
    expect(codes(flowerOutput()).some((w) => w.code === "coa_stale")).toBe(false)
  })

  it("flags a batch that differs from the batch on file, ignoring case and dashes", () => {
    expect(codes(flowerOutput(), product({ batch_ids: ["SAMPLE-B-0002"] })).some((w) => w.code === "batch_mismatch")).toBe(true)
    expect(codes(flowerOutput(), product({ batch_ids: ["sample b 0001"] })).some((w) => w.code === "batch_mismatch")).toBe(false)
    expect(codes(flowerOutput(), product({ batch_ids: [] })).some((w) => w.code === "batch_mismatch")).toBe(false)
  })

  it("flags a sample name that does not look like the product", () => {
    expect(codes(flowerOutput(), product({ title: "Blue Dream Live Resin Cart" })).some((w) => w.code === "sample_name_mismatch")).toBe(true)
    expect(codes(flowerOutput(), product({ title: "Gelato 41 - 3.5g" })).some((w) => w.code === "sample_name_mismatch")).toBe(false)
  })

  it("flags an edible above California's per-serving limit", () => {
    let output = edibleOutput()
    output = withPotency(output, "total_thc", "Total THC", [m("25", "mg/serving", "mg_per_unit"), m("250", "mg/package", "mg_per_package")])
    const warnings = codes(output, product({ title: "Watermelon Gummies", kind: EDIBLE_KIND }))
    expect(warnings.filter((w) => w.code === "unusually_high")).toHaveLength(2)
  })

  it("says nothing was proposed for a document that is not a COA", () => {
    const result = mapExtraction(normaliseOutput({ ...emptyOutput(), is_certificate_of_analysis: false }), product(), { now: NOW })
    expect(result.proposals).toEqual([])
    expect(result.warnings[0]).toMatchObject({ code: "not_a_coa", severity: "critical" })
  })

  it("uses a report date only as an unticked fallback for the test date", () => {
    const output = { ...flowerOutput(), date_tested: { found: false, value_as_printed: "", iso_date: "", page: 0, confidence: 0 } }
    const tested = byField(mapExtraction(normaliseOutput(output), product(), { now: NOW }).proposals).lab_tested_at
    expect(tested).toMatchObject({ value: "2026-09-17", preselect: false })
  })
})

describe("coa_url", () => {
  it("prefers an https link printed on the COA", () => {
    const output = { ...flowerOutput(), public_coa_url: text("https://coa.example-labs.test/SAMPLE-B-0001") }
    const url = byField(mapExtraction(normaliseOutput(output), product(), { now: NOW, stored_file_url: "https://files.example.test/x.pdf" }).proposals).coa_url
    expect(url.value).toBe("https://coa.example-labs.test/SAMPLE-B-0001")
  })

  it("never pre-ticks a printed link, shows its host, and warns when the host is not a known lab", () => {
    // A confident reading of a link to some other site: still not ticked.
    const output = { ...flowerOutput(), public_coa_url: text("https://coa-results.phish.test/SAMPLE-B-0001", 1, 0.99) }
    const result = mapExtraction(normaliseOutput(output), product(), { now: NOW })
    const url = byField(result.proposals).coa_url
    expect(url).toMatchObject({ preselect: false, link: { host: "coa-results.phish.test", known_lab: false } })
    expect(url.notes.join(" ")).toMatch(/Goes to coa-results\.phish\.test/)
    expect(result.warnings.find((w) => w.code === "coa_url_unknown_host")?.message).toMatch(/coa-results\.phish\.test/)
  })

  it("knows a listed lab domain (and its subdomains), and the list is empty by default", () => {
    const output = { ...flowerOutput(), public_coa_url: text("https://coa.example-labs.test/SAMPLE-B-0001", 1, 0.99) }
    const result = mapExtraction(normaliseOutput(output), product(), { now: NOW, known_lab_domains: ["example-labs.test"] })
    expect(byField(result.proposals).coa_url).toMatchObject({ preselect: false, link: { host: "coa.example-labs.test", known_lab: true } })
    expect(result.warnings.map((w) => w.code)).not.toContain("coa_url_unknown_host")
    expect(isKnownLabHost("evil-example-labs.test", ["example-labs.test"])).toBe(false)
    expect(knownLabDomains({})).toEqual([])
    expect(knownLabDomains({ COA_KNOWN_LAB_DOMAINS: " SCLabs.com, steephill.com ," })).toEqual(["sclabs.com", "steephill.com"])
  })

  it("falls back to the stored file when it has a public https URL", () => {
    const url = byField(mapExtraction(normaliseOutput(flowerOutput()), product(), { now: NOW, stored_file_url: "https://files.example.test/x.pdf" }).proposals).coa_url
    expect(url).toMatchObject({ value: "https://files.example.test/x.pdf", preselect: true })
  })

  it("does not set a local http file URL and says why", () => {
    const result = mapExtraction(normaliseOutput(flowerOutput()), product(), { now: NOW, stored_file_url: "http://localhost:9100/static/x.pdf" })
    expect(byField(result.proposals).coa_url).toBeUndefined()
    expect(result.warnings.find((w) => w.code === "coa_url_not_public")?.message).toMatch(/R2/)
  })
})

describe("buildPreview", () => {
  it("shows before and after, and ticks only changed, valid, confident values", () => {
    const preview = buildPreview(
      normaliseOutput(flowerOutput()),
      product({ state: { potency_unit: "percent", thc_percentage: 24.62, lab_name: "Old Lab" } }),
      { now: NOW }
    )
    const fields = Object.fromEntries(preview.fields.map((f) => [f.field, f]))
    expect(fields.thc_percentage).toMatchObject({ current: 24.62, proposed: 24.62, changed: false, selected: false })
    expect(fields.lab_name).toMatchObject({ current: "Old Lab", proposed: "Example Analytical Labs (SAMPLE)", changed: true, selected: true })
    expect(fields.cbd_percentage).toMatchObject({ current: null, proposed: 0.06, selected: true })
    expect(preview.has_critical).toBe(false)
  })

  it("runs the lab-data validation and unticks values it rejects", () => {
    let output = withPotency(flowerOutput(), "total_thc", "Total THC", [m("80.00", "%", "percent")])
    output = withPotency(output, "total_cbd", "Total CBD", [m("30.00", "%", "percent")])
    const preview = buildPreview(normaliseOutput(output), product(), { now: NOW })
    const cbd = preview.fields.find((f) => f.field === "cbd_percentage")
    expect(cbd?.errors.join(" ")).toMatch(/more than 100%/)
    expect(cbd?.selected).toBe(false)
  })

  it("rejects a test date in the future through the same validation", () => {
    const output = { ...flowerOutput(), date_tested: date("12/01/2026", "2026-12-01") }
    const tested = buildPreview(normaliseOutput(output), product(), { now: NOW }).fields.find((f) => f.field === "lab_tested_at")
    expect(tested?.errors.join(" ")).toMatch(/future/)
    expect(tested?.selected).toBe(false)
  })

  it("marks a failed panel as critical", () => {
    const output = passAll(flowerOutput())
    output.safety.overall = { result: "fail", result_as_printed: "FAILED", page: 1, confidence: 0.99 }
    expect(buildPreview(normaliseOutput(output), product(), { now: NOW }).has_critical).toBe(true)
  })

  it("works without a product (bulk mode) against an empty record", () => {
    const preview = buildPreview(normaliseOutput(flowerOutput()), null, { now: NOW })
    expect(preview.product_id).toBeNull()
    expect(preview.fields.every((f) => f.current === null || (Array.isArray(f.current) && f.current.length === 0))).toBe(true)
  })
})
