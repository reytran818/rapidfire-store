import { emptyLabState, type KindInfo, type LabState } from "../../../lab-data/types"
import type { ProductContext } from "../mapping"
import { POTENCY_KEYS, PANEL_KEYS, type CoaOutput, type MeasurementBasis, type PotencyKey } from "../schema"

// Builders for synthetic COA readings. Every lab, batch and number here is
// made up for tests.

export const notFound = { found: false, value: "", page: 0, confidence: 0 }
export const noDate = { found: false, value_as_printed: "", iso_date: "", page: 0, confidence: 0 }

export function text(value: string, page = 1, confidence = 0.97) {
  return { found: true, value, page, confidence }
}

export function date(printed: string, iso: string, page = 1, confidence = 0.95) {
  return { found: true, value_as_printed: printed, iso_date: iso, page, confidence }
}

export function m(value: string, unit: string, basis: MeasurementBasis, page = 1, confidence = 0.95) {
  return { value_as_printed: value, unit_as_printed: unit, basis, page, confidence }
}

type Measurement = ReturnType<typeof m>

export function emptyOutput(): CoaOutput {
  const potency = Object.fromEntries(
    POTENCY_KEYS.map((key) => [key, { label_as_printed: "", measurements: [] as Measurement[] }])
  ) as CoaOutput["potency"]
  const safety = Object.fromEntries(
    PANEL_KEYS.map((key) => [key, { result: "not_reported" as const, result_as_printed: "", page: 0, confidence: 0 }])
  ) as CoaOutput["safety"]
  return {
    is_certificate_of_analysis: true,
    sample_name: notFound,
    batch_id: notFound,
    lab_sample_id: notFound,
    lab_name: notFound,
    lab_license_number: notFound,
    sample_type: notFound,
    sample_category: "unknown",
    units_per_package: notFound,
    date_tested: noDate,
    date_reported: noDate,
    public_coa_url: notFound,
    potency,
    terpenes: [],
    safety,
    multiple_samples: false,
    notes: "",
  }
}

export function withPotency(output: CoaOutput, key: PotencyKey, label: string, measurements: Measurement[]): CoaOutput {
  return { ...output, potency: { ...output.potency, [key]: { label_as_printed: label, measurements } } }
}

export function passAll(output: CoaOutput): CoaOutput {
  const safety = Object.fromEntries(
    PANEL_KEYS.map((key) => [key, { result: "pass" as const, result_as_printed: "PASS", page: 2, confidence: 0.96 }])
  ) as CoaOutput["safety"]
  return { ...output, safety }
}

// A flower certificate from a fictional lab.
export function flowerOutput(): CoaOutput {
  let out: CoaOutput = {
    ...emptyOutput(),
    sample_name: text("Sample Gelato 41 Indoor Flower"),
    batch_id: text("SAMPLE-B-0001"),
    lab_name: text("Example Analytical Labs (SAMPLE)"),
    lab_license_number: text("C8-0000000-LIC"),
    sample_type: text("Flower"),
    sample_category: "flower",
    date_tested: date("09/15/2026", "2026-09-15"),
    date_reported: date("09/17/2026", "2026-09-17"),
    terpenes: [
      { name_as_printed: "β-Myrcene", value_as_printed: "0.412", unit_as_printed: "%", basis: "percent", page: 3, confidence: 0.95 },
      { name_as_printed: "Limonene", value_as_printed: "0.318", unit_as_printed: "%", basis: "percent", page: 3, confidence: 0.95 },
      { name_as_printed: "β-Caryophyllene", value_as_printed: "0.505", unit_as_printed: "%", basis: "percent", page: 3, confidence: 0.95 },
      { name_as_printed: "Caryophyllene Oxide", value_as_printed: "0.050", unit_as_printed: "%", basis: "percent", page: 3, confidence: 0.95 },
      { name_as_printed: "Terpinolene", value_as_printed: "ND", unit_as_printed: "%", basis: "percent", page: 3, confidence: 0.95 },
      { name_as_printed: "Total Terpenes", value_as_printed: "1.285", unit_as_printed: "%", basis: "percent", page: 3, confidence: 0.95 },
    ],
  }
  out = withPotency(out, "thca", "THCa", [m("27.10", "%", "percent"), m("271.0", "mg/g", "mg_per_g")])
  out = withPotency(out, "delta9_thc", "Δ9-THC", [m("0.85", "%", "percent")])
  out = withPotency(out, "total_thc", "Total THC", [m("24.62", "%", "percent"), m("246.2", "mg/g", "mg_per_g")])
  out = withPotency(out, "cbd", "CBD", [m("ND", "%", "percent")])
  out = withPotency(out, "total_cbd", "Total CBD", [m("0.06", "%", "percent")])
  out = withPotency(out, "total_cannabinoids", "Total Cannabinoids", [m("29.41", "%", "percent")])
  return passAll(out)
}

// An edible (gummy) certificate from a fictional lab.
export function edibleOutput(): CoaOutput {
  let out: CoaOutput = {
    ...emptyOutput(),
    sample_name: text("SAMPLE Watermelon Gummies 100mg"),
    batch_id: text("SAMPLE-G-0042"),
    lab_name: text("Example Analytical Labs (SAMPLE)"),
    sample_type: text("Edible - Gummy"),
    sample_category: "edible",
    units_per_package: text("10 pieces"),
    date_tested: date("08/02/2026", "2026-08-02"),
  }
  out = withPotency(out, "delta9_thc", "Δ9-THC", [
    m("0.198", "%", "percent"),
    m("9.92", "mg/serving", "mg_per_unit"),
    m("99.2", "mg/package", "mg_per_package"),
  ])
  out = withPotency(out, "total_thc", "Total THC", [m("9.92", "mg/serving", "mg_per_unit"), m("99.2", "mg/package", "mg_per_package")])
  return passAll(out)
}

export const FLOWER_KIND: KindInfo = { kind: "percent", reason: "category Flower" }
export const EDIBLE_KIND: KindInfo = { kind: "mg", reason: "category Edibles" }

export function product(overrides: Omit<Partial<ProductContext>, "state"> & { state?: Partial<LabState> } = {}): ProductContext {
  const { state, ...rest } = overrides
  return {
    id: "prod_1",
    title: "Gelato 41 - 3.5g",
    handle: "gelato-41",
    kind: FLOWER_KIND,
    batch_ids: [],
    ...rest,
    state: { ...emptyLabState(), ...(state ?? {}) },
  }
}

export const NOW = new Date("2026-10-11T12:00:00.000Z")
