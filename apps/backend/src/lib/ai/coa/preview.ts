import { valuesEqual } from "../../lab-data/diff"
import { emptyLabState, type LabField, type LabValue } from "../../lab-data/types"
import { validateLabInput } from "../../lab-data/validate"
import {
  mapExtraction,
  type CoaWarning,
  type MappingOptions,
  type ProductContext,
} from "./mapping"
import type { CoaExtraction } from "./normalise"

// The review the admin shows: for each field the reader can fill, what is
// stored now, what the certificate says, where (page) and how sure the model
// was, plus warnings. Building a preview NEVER writes anything; saving is a
// separate, explicit staff action through the coa-apply workflow.

export type PreviewField = {
  field: LabField
  current: LabValue
  proposed: LabValue
  as_printed: string
  source: string
  page: number | null
  confidence: number
  // proposed differs from current.
  changed: boolean
  // Ticked by default: changed, valid, confident and not a fallback source.
  selected: boolean
  errors: string[]
  notes: string[]
  // coa_url only: where the link goes (see mapping.ts).
  link: { host: string; known_lab: boolean } | null
}

export type CoaPreview = {
  product_id: string | null
  unit: string | null
  unit_reason: string
  fields: PreviewField[]
  warnings: CoaWarning[]
  // A failed safety panel or "not a COA": the admin asks for an explicit
  // acknowledgement before saving, and the server checks it.
  has_critical: boolean
}

// Fields the reader may ever write. Effects and strain type are not here on
// purpose: a lab certificate does not state them.
export const COA_WRITABLE_FIELDS: LabField[] = [
  "potency_unit",
  "thc_percentage",
  "cbd_percentage",
  "total_cannabinoids_percentage",
  "thc_mg_per_unit",
  "cbd_mg_per_unit",
  "thc_mg_total",
  "cbd_mg_total",
  "terpenes",
  "lab_name",
  "lab_tested_at",
  "lab_batch_id",
  "coa_url",
]

export function buildPreview(
  extraction: CoaExtraction,
  product: ProductContext | null,
  options: MappingOptions = {}
): CoaPreview {
  const now = options.now ?? new Date()
  const mapping = mapExtraction(extraction, product, { ...options, now })
  const current = product?.state ?? emptyLabState()

  const input: Partial<Record<LabField, unknown>> = {}
  for (const proposal of mapping.proposals) {
    input[proposal.field] = proposal.value
  }
  const validation = validateLabInput(input, {
    kind: product?.kind ?? { kind: "unknown", reason: "no product chosen yet" },
    current,
    now,
  })

  const fields: PreviewField[] = mapping.proposals.map((proposal) => {
    const errors = validation.errors.filter((e) => e.field === proposal.field).map((e) => e.message)
    const changed = !valuesEqual(current[proposal.field], proposal.value)
    return {
      field: proposal.field,
      current: current[proposal.field],
      proposed: proposal.value,
      as_printed: proposal.as_printed,
      source: proposal.source,
      page: proposal.page,
      confidence: proposal.confidence,
      changed,
      selected: changed && errors.length === 0 && proposal.preselect,
      errors,
      notes: proposal.notes,
      link: proposal.link ?? null,
    }
  })

  const warnings: CoaWarning[] = [...mapping.warnings]
  // Cross-field problems the validator found (THC + CBD > 100, per unit >
  // total) that are not tied to a proposed field.
  const fieldSet = new Set(mapping.proposals.map((p) => p.field))
  for (const error of validation.errors) {
    if (!error.field || error.field === "row" || !fieldSet.has(error.field)) {
      warnings.push({ code: error.code, severity: "warning", message: error.message })
    }
  }
  for (const warning of validation.warnings) {
    warnings.push({ code: warning.code, severity: "warning", message: warning.message })
  }

  return {
    product_id: product?.id ?? null,
    unit: mapping.unit,
    unit_reason: mapping.unit_reason,
    fields,
    warnings,
    has_critical: warnings.some((w) => w.severity === "critical"),
  }
}
