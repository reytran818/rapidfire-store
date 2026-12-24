import {
  createStep,
  createWorkflow,
  StepResponse,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { COA_WRITABLE_FIELDS } from "../../lib/ai/coa/preview"
import { valuesEqual } from "../../lib/lab-data/diff"
import type { AppliedChange } from "../../lib/lab-data/rollback"
import type { Issue, LabField, LabPatch } from "../../lib/lab-data/types"
import { loadCoaRow, previewForRow, strainService } from "./coa-shared"
import { prepareSingleEdit } from "./prepare-edit"
import { applyLabChangesStep } from "./steps/apply-lab-changes"

export type CoaApplyInput = {
  extraction_id: string
  product_id: string
  // Values the staff member confirmed (or edited) in the review. Only fields
  // the reader may write are accepted; they go through the normal lab-data
  // validation exactly like a hand edit.
  values: Partial<Record<LabField, unknown>>
  actor_id: string | null
  // Required when the certificate has a critical warning (failed safety
  // panel, not a COA).
  acknowledge_critical?: boolean
}

type Validated = {
  product_id: string
  patch: LabPatch
  warnings: Issue[]
  // "coa_ai" only when every saved value is exactly what the reader
  // proposed; any value staff changed (or added) makes the save "manual".
  data_source: "coa_ai" | "manual"
  edited_fields: string[]
}

/**
 * Values staff changed from the reader's proposal, or set for a field the
 * reader did not propose. data_source is one column per profile, so a save
 * with any such value is stamped "manual" (a person typed it); the per-field
 * provenance (proposed value, edited or not) is kept in the reading's
 * applied_changes log.
 */
export function editedFields(patch: LabPatch, proposals: Array<{ field: LabField; proposed: unknown }>): string[] {
  return (Object.keys(patch) as LabField[]).filter((field) => {
    const proposal = proposals.find((p) => p.field === field)
    return !proposal || !valuesEqual(patch[field] ?? null, (proposal.proposed ?? null) as LabPatch[LabField])
  })
}

export function checkApplyFields(values: Partial<Record<LabField, unknown>>): void {
  const fields = Object.keys(values)
  if (fields.length === 0) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Select at least one value to save.")
  }
  const notAllowed = fields.filter((f) => !COA_WRITABLE_FIELDS.includes(f as LabField))
  if (notAllowed.length) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `The certificate reader cannot set: ${notAllowed.join(", ")}.`
    )
  }
}

export const validateCoaApplyStep = createStep(
  "validate-coa-apply",
  async (input: CoaApplyInput, { container }) => {
    checkApplyFields(input.values)
    const row = await loadCoaRow(container, input.extraction_id)
    if (row.status !== "succeeded" && row.status !== "applied") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "This certificate reading has no usable result. Read the certificate again or enter the values by hand."
      )
    }
    const preview = await previewForRow(container, row, input.product_id)
    if (!preview) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "The stored result of this reading is not usable.")
    }
    if (preview.has_critical && !input.acknowledge_critical) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "This certificate has a critical warning (for example a failed safety test). Confirm you have checked it before saving."
      )
    }
    const prepared = await prepareSingleEdit(container, input.product_id, input.values)
    if (prepared.errors.length > 0) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        prepared.errors.map((e) => `${e.field ?? "row"}: ${e.message}`).join(" ")
      )
    }
    const patch = prepared.patch
    const edited = editedFields(patch, preview.fields)
    return new StepResponse<Validated>({
      product_id: input.product_id,
      patch,
      warnings: prepared.warnings,
      data_source: edited.length ? "manual" : "coa_ai",
      edited_fields: edited,
    })
  }
)

type Recorded = {
  id: string
  previous: {
    status: string
    applied_by: string | null
    applied_at: Date | string | null
    applied_product_id: string | null
    applied_changes: unknown
  }
}

// Appends this save to the reading's log row, so a value on a product can be
// traced to the certificate, the model output and the person who confirmed it.
export const recordCoaApplyStep = createStep(
  "record-coa-apply",
  async (
    input: {
      extraction_id: string
      product_id: string
      actor_id: string | null
      applied: AppliedChange[]
      data_source: "coa_ai" | "manual"
      edited_fields: string[]
    },
    { container }
  ) => {
    const row = await loadCoaRow(container, input.extraction_id)
    const history = Array.isArray(row.applied_changes) ? (row.applied_changes as unknown[]) : []
    const appliedAt = new Date()
    const changes = input.applied
      .filter((c) => c.product_id === input.product_id)
      .flatMap((c) =>
        Object.keys(c.after)
          .filter((key) => !["data_source", "updated_by", "lab_updated_at"].includes(key))
          .map((field) => ({
            field,
            before: c.before[field as keyof typeof c.before] ?? null,
            after: c.after[field as keyof typeof c.after] ?? null,
            // Per-field provenance: as the reader proposed it, or typed by staff.
            source: input.edited_fields.includes(field) ? "staff_edit" : "coa_ai",
          }))
      )
    await strainService(container).updateCoaExtractions({
      id: row.id,
      status: "applied",
      applied_by: input.actor_id,
      applied_at: appliedAt,
      applied_product_id: input.product_id,
      applied_changes: [
        ...history,
        {
          product_id: input.product_id,
          applied_by: input.actor_id,
          applied_at: appliedAt.toISOString(),
          data_source: input.data_source,
          changes,
        },
      ],
    } as never)
    return new StepResponse<{ fields: string[] }, Recorded>(
      { fields: changes.map((c) => c.field) },
      {
        id: row.id,
        previous: {
          status: row.status,
          applied_by: row.applied_by,
          applied_at: row.applied_at,
          applied_product_id: row.applied_product_id,
          applied_changes: row.applied_changes,
        },
      }
    )
  },
  async (recorded, { container }) => {
    if (!recorded) {
      return
    }
    await strainService(container).updateCoaExtractions({
      id: recorded.id,
      ...recorded.previous,
      applied_at: recorded.previous.applied_at ? new Date(recorded.previous.applied_at) : null,
    } as never)
  }
)

// Saves the values staff confirmed from a certificate reading. Same
// validation and write step as a hand edit (prepareSingleEdit +
// applyLabChangesStep, with compensation), stamped data_source "coa_ai" when
// every value is as the reader proposed it, else "manual", and recorded on
// the reading's log row with per-field provenance.
export const coaApplyWorkflow = createWorkflow("coa-apply", (input: CoaApplyInput) => {
  const validated = validateCoaApplyStep(input)
  const applyInput = transform({ validated, input }, ({ validated, input }) => ({
    items: [{ product_id: validated.product_id, patch: validated.patch }],
    actor_id: input.actor_id,
    data_source: validated.data_source,
  }))
  const applied = applyLabChangesStep(applyInput)
  const recordInput = transform({ applied, input, validated }, ({ applied, input, validated }) => ({
    extraction_id: input.extraction_id,
    product_id: input.product_id,
    actor_id: input.actor_id,
    applied: applied.applied,
    data_source: validated.data_source,
    edited_fields: validated.edited_fields,
  }))
  const recorded = recordCoaApplyStep(recordInput)
  const result = transform({ applied, validated, recorded }, ({ applied, validated, recorded }) => ({
    applied: applied.applied,
    unchanged: applied.unchanged,
    fields: recorded.fields,
    warnings: validated.warnings,
  }))
  return new WorkflowResponse(result)
})
