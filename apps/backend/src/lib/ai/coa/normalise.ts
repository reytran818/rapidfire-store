import {
  PANEL_KEYS,
  POTENCY_KEYS,
  type CoaOutput,
  type MeasurementBasis,
  type PanelKey,
  type PanelResult,
  type PotencyKey,
  type SampleCategory,
} from "./schema"

// Turns the model's transcription into the reader's working shape: absent
// values become null, numbers are parsed from the printed text (never from
// the model's interpretation), confidences are clamped to 0..1 and pages to
// positive integers. Nothing here invents a value.

export type Located<T> = {
  value: T
  as_printed: string
  page: number | null
  confidence: number
}

export type DateValue = {
  // YYYY-MM-DD when the model gave an unambiguous, real calendar date.
  iso: string | null
  as_printed: string
  page: number | null
  confidence: number
}

export type NumberQualifier = "not_detected" | "below_loq" | "not_tested" | "unparsed"

export type MeasurementValue = {
  // Parsed number, or null for ND / <LOQ / NT / unreadable text.
  value: number | null
  qualifier: NumberQualifier | null
  as_printed: string
  unit: string
  basis: MeasurementBasis
  page: number | null
  confidence: number
}

export type AnalyteValue = {
  label: string
  measurements: MeasurementValue[]
}

export type TerpeneValue = {
  name: string
  value: number | null
  qualifier: NumberQualifier | null
  as_printed: string
  unit: string
  basis: "percent" | "mg_per_g" | "other"
  page: number | null
  confidence: number
}

export type PanelValue = {
  // null = not reported.
  result: Exclude<PanelResult, "not_reported"> | null
  as_printed: string
  page: number | null
  confidence: number
}

export type CoaExtraction = {
  is_coa: boolean
  sample_name: Located<string> | null
  batch_id: Located<string> | null
  lab_sample_id: Located<string> | null
  lab_name: Located<string> | null
  lab_license_number: Located<string> | null
  sample_type: Located<string> | null
  sample_category: SampleCategory
  units_per_package: Located<string> | null
  date_tested: DateValue | null
  date_reported: DateValue | null
  public_coa_url: Located<string> | null
  potency: Record<PotencyKey, AnalyteValue | null>
  terpenes: TerpeneValue[]
  safety: Record<PanelKey, PanelValue | null>
  multiple_samples: boolean
  notes: string | null
}

export function clampConfidence(value: unknown): number {
  const num = typeof value === "number" && Number.isFinite(value) ? value : 0
  return Math.min(1, Math.max(0, Math.round(num * 1000) / 1000))
}

export function cleanPage(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null
}

function cleanText(value: unknown, max = 300): string {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max)
    : ""
}

function located(field: { found: boolean; value: string; page: number; confidence: number }): Located<string> | null {
  const text = cleanText(field.value)
  if (!field.found || !text) {
    return null
  }
  return { value: text, as_printed: text, page: cleanPage(field.page), confidence: clampConfidence(field.confidence) }
}

function isRealDate(iso: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!match) {
    return false
  }
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const probe = new Date(Date.UTC(y, m - 1, d))
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d
}

function dateValue(field: {
  found: boolean
  value_as_printed: string
  iso_date: string
  page: number
  confidence: number
}): DateValue | null {
  const printed = cleanText(field.value_as_printed, 60)
  if (!field.found || !printed) {
    return null
  }
  const iso = cleanText(field.iso_date, 20)
  return {
    iso: isRealDate(iso) ? iso : null,
    as_printed: printed,
    page: cleanPage(field.page),
    confidence: clampConfidence(field.confidence),
  }
}

// Reads a number from printed text such as "24.13", "24.13 %", "1,250.5" or
// "0.41%". ND, <LOQ, NT and anything that is not a single plain number give
// null with a qualifier. "<0.10" is below the limit, NOT 0.10.
export function parsePrintedNumber(raw: string): { value: number | null; qualifier: NumberQualifier | null } {
  const text = raw.normalize("NFKC").trim()
  if (!text) {
    return { value: null, qualifier: "unparsed" }
  }
  const lower = text.toLowerCase()
  if (/^(nd|n\/d|n\.d\.?|none detected|not detected|<\s*lod|bdl)$/.test(lower)) {
    return { value: null, qualifier: "not_detected" }
  }
  if (/^(<\s*loq|bql|bloq|<\s*[\d.,]+.*|below loq|trace)$/.test(lower)) {
    return { value: null, qualifier: "below_loq" }
  }
  if (/^(nt|n\/t|not tested|na|n\/a|nr)$/.test(lower)) {
    return { value: null, qualifier: "not_tested" }
  }
  const stripped = lower.replace(/\s*(%|mg\/?g|mg|% ?w\/w)$/, "").trim()
  if (!/^\d{1,3}(,\d{3})*(\.\d+)?$|^\d+(\.\d+)?$/.test(stripped)) {
    return { value: null, qualifier: "unparsed" }
  }
  const value = Number(stripped.replace(/,/g, ""))
  return Number.isFinite(value) ? { value, qualifier: null } : { value: null, qualifier: "unparsed" }
}

export function normaliseOutput(output: CoaOutput): CoaExtraction {
  const potency = {} as Record<PotencyKey, AnalyteValue | null>
  for (const key of POTENCY_KEYS) {
    const analyte = output.potency[key]
    const measurements: MeasurementValue[] = (analyte?.measurements ?? [])
      .map((m) => {
        const asPrinted = cleanText(m.value_as_printed, 40)
        const parsed = parsePrintedNumber(asPrinted)
        return {
          value: parsed.value,
          qualifier: parsed.qualifier,
          as_printed: asPrinted,
          unit: cleanText(m.unit_as_printed, 40),
          basis: m.basis,
          page: cleanPage(m.page),
          confidence: clampConfidence(m.confidence),
        }
      })
      .filter((m) => m.as_printed !== "")
    potency[key] = measurements.length ? { label: cleanText(analyte.label_as_printed, 60), measurements } : null
  }

  const terpenes: TerpeneValue[] = (output.terpenes ?? [])
    .map((t) => {
      const asPrinted = cleanText(t.value_as_printed, 40)
      const parsed = parsePrintedNumber(asPrinted)
      return {
        name: cleanText(t.name_as_printed, 60),
        value: parsed.value,
        qualifier: parsed.qualifier,
        as_printed: asPrinted,
        unit: cleanText(t.unit_as_printed, 40),
        basis: t.basis,
        page: cleanPage(t.page),
        confidence: clampConfidence(t.confidence),
      }
    })
    // A "total terpenes" row is a sum, never a terpene.
    .filter((t) => t.name !== "" && !/\btotal\b/i.test(t.name))

  const safety = {} as Record<PanelKey, PanelValue | null>
  for (const key of PANEL_KEYS) {
    const panel = output.safety[key]
    safety[key] =
      !panel || panel.result === "not_reported"
        ? null
        : {
            result: panel.result,
            as_printed: cleanText(panel.result_as_printed, 60),
            page: cleanPage(panel.page),
            confidence: clampConfidence(panel.confidence),
          }
  }

  const notes = cleanText(output.notes, 600)
  return {
    is_coa: output.is_certificate_of_analysis,
    sample_name: located(output.sample_name),
    batch_id: located(output.batch_id),
    lab_sample_id: located(output.lab_sample_id),
    lab_name: located(output.lab_name),
    lab_license_number: located(output.lab_license_number),
    sample_type: located(output.sample_type),
    sample_category: output.sample_category,
    units_per_package: located(output.units_per_package),
    date_tested: dateValue(output.date_tested),
    date_reported: dateValue(output.date_reported),
    public_coa_url: located(output.public_coa_url),
    potency,
    terpenes,
    safety,
    multiple_samples: output.multiple_samples,
    notes: notes || null,
  }
}
