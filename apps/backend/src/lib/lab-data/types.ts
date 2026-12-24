// Shared types for the lab-data library. Everything in src/lib/lab-data is
// pure (no Medusa, no database) except `xlsx.ts` and `encoding.ts`, which only
// touch buffers.

export const POTENCY_UNITS = ["percent", "mg"] as const
export type PotencyUnit = (typeof POTENCY_UNITS)[number]

export const STRAIN_TYPES = ["indica", "sativa", "hybrid", "cbd"] as const
export type StrainType = (typeof STRAIN_TYPES)[number]

// coa_ai: values read from a certificate by the AI COA reader and confirmed
// by staff (src/lib/ai/coa).
export const DATA_SOURCES = ["manual", "bulk_upload", "coa_ai"] as const
export type DataSource = (typeof DATA_SOURCES)[number]

export type FieldKind =
  | "unit"
  | "percent"
  | "mg"
  | "strain_type"
  | "list"
  | "text"
  | "date"
  | "url"

export type LabField =
  | "potency_unit"
  | "thc_percentage"
  | "cbd_percentage"
  | "total_cannabinoids_percentage"
  | "thc_mg_per_unit"
  | "cbd_mg_per_unit"
  | "thc_mg_total"
  | "cbd_mg_total"
  | "strain_type"
  | "effects"
  | "terpenes"
  | "lab_name"
  | "lab_tested_at"
  | "lab_batch_id"
  | "coa_url"

// Bookkeeping columns written on every lab-data change. They are snapshotted
// for rollback but never edited by staff.
export type FeelingsMetaField = "effects_source" | "effects_suggested_at" | "effects_model"
export type LabMetaField = "data_source" | "updated_by" | "lab_updated_at" | FeelingsMetaField

export type LabValue = number | string | string[] | null

// What is stored for a product (lists are [] when empty, dates are
// YYYY-MM-DD strings, everything else null when unknown).
export type LabState = Record<LabField, LabValue>
export type LabMetaState = Record<Exclude<LabMetaField, FeelingsMetaField>, string | null> & Partial<Record<FeelingsMetaField, string | null>>

// A patch only has keys for fields that should change. `null` means "erase".
export type LabPatch = Partial<Record<LabField, LabValue>>

export type Issue = {
  field?: LabField | "row"
  code: string
  message: string
}

export type FieldChange = {
  field: LabField
  before: LabValue
  after: LabValue
  action: "set" | "clear"
}

export type ProductKind = "percent" | "mg" | "none" | "unknown"

export type KindInfo = {
  kind: ProductKind
  // Where the decision came from, for display ("category Edibles").
  reason: string
}

export const FIELD_KIND: Record<LabField, FieldKind> = {
  potency_unit: "unit",
  thc_percentage: "percent",
  cbd_percentage: "percent",
  total_cannabinoids_percentage: "percent",
  thc_mg_per_unit: "mg",
  cbd_mg_per_unit: "mg",
  thc_mg_total: "mg",
  cbd_mg_total: "mg",
  strain_type: "strain_type",
  effects: "list",
  terpenes: "list",
  lab_name: "text",
  lab_tested_at: "date",
  lab_batch_id: "text",
  coa_url: "url",
}

// Column order used by the template and by the admin UI.
export const LAB_FIELDS = Object.keys(FIELD_KIND) as LabField[]

export const PERCENT_FIELDS: LabField[] = [
  "thc_percentage",
  "cbd_percentage",
  "total_cannabinoids_percentage",
]

export const MG_FIELDS: LabField[] = [
  "thc_mg_per_unit",
  "cbd_mg_per_unit",
  "thc_mg_total",
  "cbd_mg_total",
]

export const META_FIELDS: LabMetaField[] = [
  "data_source",
  "updated_by",
  "lab_updated_at",
  "effects_source",
  "effects_suggested_at",
  "effects_model",
]

export function emptyLabState(): LabState {
  const state = {} as LabState
  for (const field of LAB_FIELDS) {
    state[field] = FIELD_KIND[field] === "list" ? [] : null
  }
  return state
}
