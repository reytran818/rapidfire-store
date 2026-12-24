import { z } from "@medusajs/framework/zod"

// Output schema for the COA reader (Claude structured outputs).
//
// The model TRANSCRIBES; this code converts. Every value is copied as printed
// (number and unit as text, "<LOQ" and "ND" kept), with its page and a
// confidence. Numbers, units and dates are interpreted in normalise.ts and
// mapping.ts, never by the model.
//
// Absence is explicit instead of nullable: `found: false` with empty strings
// and page 0, or an empty `measurements` list. That keeps the schema free of
// union types (structured outputs limit how many a schema may use) and makes
// "not printed" a deliberate answer. normalise.ts turns it into null.

const page = z
  .number()
  .int()
  .describe("1-based page number in the document where the value is printed. 0 when not found.")

const confidence = z
  .number()
  .describe(
    "Probability from 0 to 1 that the transcription is exactly what is printed AND sits in the right field. 0 when not found."
  )

const PrintedText = z.object({
  found: z.boolean().describe("true only if the value is printed and legible"),
  value: z.string().describe('Exactly as printed. "" when not found.'),
  page,
  confidence,
})

const PrintedDate = z.object({
  found: z.boolean(),
  value_as_printed: z.string().describe('Exactly as printed, e.g. "03/14/2026". "" when not found.'),
  iso_date: z
    .string()
    .describe('The same date as YYYY-MM-DD when it is unambiguous, otherwise "". Never guess a missing part.'),
  page,
  confidence,
})

export const MEASUREMENT_BASES = [
  "percent",
  "mg_per_g",
  "mg_per_unit",
  "mg_per_package",
  "mg_per_ml",
  "other",
] as const
export type MeasurementBasis = (typeof MEASUREMENT_BASES)[number]

const Measurement = z.object({
  value_as_printed: z
    .string()
    .describe('The number or result exactly as printed, e.g. "24.13", "<LOQ", "ND", "NT". No unit here.'),
  unit_as_printed: z.string().describe('The unit exactly as printed, e.g. "%", "mg/g", "mg/serving", "mg/pkg".'),
  basis: z
    .enum(MEASUREMENT_BASES)
    .describe(
      "percent = % or % w/w. mg_per_g = mg/g. mg_per_unit = per serving, piece, gummy, unit or dose. mg_per_package = per package, container or whole product. mg_per_ml = mg/mL. other = anything else."
    ),
  page,
  confidence,
})

const Analyte = z.object({
  label_as_printed: z.string().describe('The row label as printed, e.g. "Δ9-THC". "" when not reported.'),
  measurements: z
    .array(Measurement)
    .describe("Every column printed for this exact analyte (percent, mg/g, per serving, per package). [] when not reported."),
})

export const POTENCY_KEYS = [
  "thc",
  "thca",
  "delta9_thc",
  "cbd",
  "cbda",
  "total_thc",
  "total_cbd",
  "total_cannabinoids",
] as const
export type PotencyKey = (typeof POTENCY_KEYS)[number]

const Terpene = z.object({
  name_as_printed: z.string(),
  value_as_printed: z.string().describe('Exactly as printed, e.g. "0.412", "<LOQ", "ND".'),
  unit_as_printed: z.string(),
  basis: z.enum(["percent", "mg_per_g", "other"]),
  page,
  confidence,
})

export const PANEL_RESULTS = ["pass", "fail", "not_tested", "not_reported"] as const
export type PanelResult = (typeof PANEL_RESULTS)[number]

const Panel = z.object({
  result: z
    .enum(PANEL_RESULTS)
    .describe(
      'pass / fail only when the COA prints that verdict for this panel. not_tested when it prints "NT" or "Not Tested". not_reported when the panel is absent or has numbers but no verdict.'
    ),
  result_as_printed: z.string().describe('The verdict exactly as printed. "" when not reported.'),
  page,
  confidence,
})

export const PANEL_KEYS = [
  "overall",
  "pesticides",
  "heavy_metals",
  "microbials",
  "mycotoxins",
  "residual_solvents",
  "moisture",
] as const
export type PanelKey = (typeof PANEL_KEYS)[number]

export const SAMPLE_CATEGORIES = [
  "flower",
  "pre_roll",
  "vape",
  "concentrate",
  "edible",
  "beverage",
  "tincture",
  "topical",
  "capsule",
  "other",
  "unknown",
] as const
export type SampleCategory = (typeof SAMPLE_CATEGORIES)[number]

export const CoaOutputSchema = z.object({
  is_certificate_of_analysis: z
    .boolean()
    .describe("false when the document is not a cannabis lab certificate of analysis; then leave everything else empty."),
  sample_name: PrintedText.describe("Product or sample name as printed."),
  batch_id: PrintedText.describe("Batch, lot or METRC/package id of the SAMPLE (not the lab's own sample id unless that is the only id)."),
  lab_sample_id: PrintedText.describe("The lab's own sample or report number."),
  lab_name: PrintedText,
  lab_license_number: PrintedText,
  sample_type: PrintedText.describe('Sample type or matrix as printed, e.g. "Flower", "Edible - Gummy".'),
  sample_category: z.enum(SAMPLE_CATEGORIES),
  units_per_package: PrintedText.describe('Servings or units per package as printed, e.g. "10 pieces". Empty if not printed.'),
  date_tested: PrintedDate.describe("Date of analysis / tested / completed. Not the sampled, received or reported date."),
  date_reported: PrintedDate.describe("Report, issue or certificate date."),
  public_coa_url: PrintedText.describe("A full https:// web address printed as text where this COA can be viewed. Never read QR codes."),
  potency: z.object(
    Object.fromEntries(POTENCY_KEYS.map((key) => [key, Analyte])) as Record<PotencyKey, typeof Analyte>
  ),
  terpenes: z
    .array(Terpene)
    .describe("Every individual terpene row in the terpene panel, including ND rows. Never include a total terpenes row."),
  safety: z.object(
    Object.fromEntries(PANEL_KEYS.map((key) => [key, Panel])) as Record<PanelKey, typeof Panel>
  ),
  multiple_samples: z.boolean().describe("true when the document reports more than one sample or product."),
  notes: z
    .string()
    .describe("Short notes for staff about anything ambiguous or unreadable (max 3 sentences). \"\" if none."),
})

export type CoaOutput = z.infer<typeof CoaOutputSchema>
