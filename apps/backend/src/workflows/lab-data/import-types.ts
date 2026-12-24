import type { ImportCounts, PreviewRow } from "../../lib/lab-data/import-rows"
import type { RollbackAction } from "../../lib/lab-data/rollback"

export const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000

// Shape of lab_import.rows.
export type StoredPreview = {
  ignored_columns: string[]
  lab_columns: string[]
  rows: PreviewRow[]
}

export type StoredCounts = ImportCounts & {
  applied?: number
  skipped?: number
  unchanged?: number
}

export type RollbackReportEntry = {
  product_id: string
  strain_profile_id: string
  outcome: RollbackAction["kind"]
  restored: string[]
  conflicts: string[]
  reason?: string
}
