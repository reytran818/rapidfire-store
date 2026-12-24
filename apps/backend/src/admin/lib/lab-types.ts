// Types for the /admin/lab-data API, as seen by the admin UI.

export type LabValue = number | string | string[] | null

export type LabFieldName =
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

export type LabState = Record<LabFieldName, LabValue>

export type Completeness = {
  applicable: boolean
  score: number
  checks: { potency: boolean; effects: boolean; terpenes: boolean; coa: boolean }
  missing: Array<"thc" | "effects" | "terpenes" | "coa">
  effects_ai_suggested: boolean
}

export type LabProduct = {
  product_id: string
  handle: string
  title: string
  thumbnail: string | null
  status: string | null
  /** ISO time the product was created. */
  created_at: string | null
  /** Units available at the warehouse (one count per inventory item); null when stock is not tracked. */
  available_total: number | null
  /** Read-only: the studio photo the product shows. */
  photo_state: "cutout" | "original" | "none"
  legacy_id: string | null
  skus: string[]
  sku_count: number
  categories: string[]
  product_type: string | null
  expected_unit: "percent" | "mg" | "none" | "unknown"
  expected_unit_reason: string
  profile_id: string | null
  lab: LabState
  lab_meta: {
    effects_source?: "staff" | "ai_suggested" | null
    effects_suggested_at?: string | null
    effects_model?: string | null
    data_source: "manual" | "bulk_upload" | "coa_ai" | null
    updated_by: string | null
    lab_updated_at: string | null
  }
  completeness: Completeness
}

export type LabSummary = {
  total: number
  applicable: number
  complete: number
  ai_suggested_effects: number
  missing_thc: number
  missing_effects: number
  missing_terpenes: number
  missing_coa: number
}

export type LabCategory = { id: string; name: string; handle: string; count: number }

export type ListResponse = {
  products: LabProduct[]
  count: number
  offset: number
  limit: number
  summary: LabSummary
  // Which product status the summary counts (published unless the request asked for another).
  summary_status: string
  categories: LabCategory[]
}

export type MissingFilter = "thc" | "effects" | "terpenes" | "coa"

export type Issue = { field?: string; code: string; message: string }

export type FieldChange = {
  field: LabFieldName
  before: LabValue
  after: LabValue
  action: "set" | "clear"
}

export type PreviewRow = {
  row: number
  key: { handle: string; legacy_id: string; sku: string }
  status: "ready" | "no_change" | "error" | "unmatched"
  match: {
    product_id: string
    handle: string
    title: string
    category: string
    by: "handle" | "legacy_id" | "sku"
    has_profile: boolean
    placeholder_potency: boolean
  } | null
  changes: FieldChange[]
  errors: Issue[]
  warnings: Issue[]
}

export type ImportCounts = {
  total: number
  ready: number
  no_change: number
  with_errors: number
  unmatched: number
  with_warnings: number
  applied?: number
  skipped?: number
  unchanged?: number
}

export type PreviewResponse = {
  import_id: string
  file_name: string
  counts: ImportCounts
  ignored_columns: string[]
  lab_columns: string[]
  rows: PreviewRow[]
}

export type ApplyResponse = {
  import_id: string
  counts: ImportCounts
  applied: Array<{ row: number; product_id: string; created_profile: boolean; fields: string[] }>
  skipped: Array<{ row: number; reason: string }>
}

export type ImportRecord = {
  id: string
  file_name: string
  file_type: string
  status: "previewed" | "applying" | "applied" | "failed" | "rolled_back"
  counts: ImportCounts
  created_at: string | null
  applied_at: string | null
  applied_by_email: string | null
  rolled_back_at: string | null
  rolled_back_by_email: string | null
}

export type RollbackResponse = {
  import_id: string
  restored: number
  profiles_removed: number
  skipped: number
  conflicts: Array<{ product_id: string; conflicts: string[] }>
}
