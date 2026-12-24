import {
  createStep,
  createWorkflow,
  StepResponse,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { productFeelingsInput, verifiedFeelingsProvenance } from "./suggest-feelings"
import { changesToPatch } from "../../lib/lab-data/diff"
import type { Issue, LabField } from "../../lib/lab-data/types"
import { prepareSingleEdit } from "./prepare-edit"
import { applyLabChangesStep } from "./steps/apply-lab-changes"

export type UpdateLabDataInput = {
  product_id: string
  // Raw values from the admin form or API: empty = no change, null or CLEAR = erase.
  values: Partial<Record<LabField, unknown>> & { effects_source?: string; effects_generation_id?: string }
  actor_id: string | null
}

const validateSingleEditStep = createStep(
  "validate-single-edit",
  async (input: UpdateLabDataInput, { container }) => {
    const prepared = await prepareSingleEdit(container, input.product_id, input.values)
    if (prepared.errors.length > 0) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        prepared.errors.map((e) => `${e.field ?? "row"}: ${e.message}`).join(" ")
      )
    }
    const feelings = prepared.patch.effects !== undefined ? await verifiedFeelingsProvenance(container, {
      terms: Array.isArray(prepared.patch.effects) ? prepared.patch.effects : [],
      source: input.values.effects_source,
      suggestion_id: input.values.effects_generation_id,
      product_id: input.product_id,
      facts: productFeelingsInput(prepared.product, prepared.patch.strain_type === null ? null : typeof prepared.patch.strain_type === "string" ? prepared.patch.strain_type : undefined),
    }) : undefined
    return new StepResponse({
      feelings,
      product_id: input.product_id,
      patch: { ...changesToPatch(prepared.changes), ...(feelings ? { effects: prepared.patch.effects } : {}) },
      warnings: prepared.warnings as Issue[],
    })
  }
)

// Edits one product's lab data. Creates the strain profile and links it to the
// product when it does not exist yet; compensation restores the previous
// values (or removes the new profile) if anything after validation fails.
export const updateLabDataWorkflow = createWorkflow(
  "update-lab-data",
  (input: UpdateLabDataInput) => {
    const validated = validateSingleEditStep(input)
    const applyInput = transform({ validated, input }, ({ validated, input }) => ({
      items: [{ product_id: validated.product_id, patch: validated.patch, feelings: validated.feelings, feelings_generation_id: input.values.effects_generation_id }],
      actor_id: input.actor_id,
      data_source: "manual" as const,
    }))
    const applied = applyLabChangesStep(applyInput)
    const result = transform({ applied, validated }, ({ applied, validated }) => ({
      applied: applied.applied,
      unchanged: applied.unchanged,
      warnings: validated.warnings,
    }))
    return new WorkflowResponse(result)
  }
)
