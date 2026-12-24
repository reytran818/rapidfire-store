import {
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { acquireLockStep, releaseLockStep } from "@medusajs/medusa/core-flows"
import type { ParsedSheet } from "../../lib/lab-data/sheet"
import { applyLabChangesStep } from "./steps/apply-lab-changes"
import {
  buildImportPreviewStep,
  claimImportStep,
  executeImportRollbackStep,
  finalizeImportStep,
  markImportRolledBackStep,
  planImportRollbackStep,
  revalidateImportStep,
} from "./steps/import-steps"

export type PreviewLabImportInput = {
  file_name: string
  file_type: "csv" | "xlsx"
  sheet: ParsedSheet
  actor_id: string | null
}

// Dry run: matches and validates the rows and stores the result. No product or
// strain profile is written.
export const previewLabImportWorkflow = createWorkflow(
  "preview-lab-import",
  (input: PreviewLabImportInput) => {
    const preview = buildImportPreviewStep(input)
    return new WorkflowResponse(preview)
  }
)

export type ApplyLabImportInput = {
  import_id: string
  rows: number[]
  actor_id: string | null
}

export const applyLabImportWorkflow = createWorkflow(
  "apply-lab-import",
  (input: ApplyLabImportInput) => {
    acquireLockStep({
      key: transform({ input }, ({ input }) => `lab-import-${input.import_id}`),
      timeout: 5,
      ttl: 120,
    })
    const claimed = claimImportStep({ import_id: input.import_id })
    const plan = revalidateImportStep(
      transform({ claimed, input }, ({ claimed, input }) => ({
        claimed,
        selected_rows: input.rows,
      }))
    )
    const applied = applyLabChangesStep(
      transform({ plan, input }, ({ plan, input }) => ({
        items: plan.items,
        actor_id: input.actor_id,
        data_source: "bulk_upload" as const,
      }))
    )
    const done = finalizeImportStep(
      transform({ claimed, applied, plan, input }, ({ claimed, applied, plan, input }) => ({
        import_id: claimed.import_id,
        actor_id: input.actor_id,
        counts: claimed.counts,
        applied: applied.applied,
        skipped: plan.skipped.length,
        unchanged: applied.unchanged.length,
      }))
    )
    releaseLockStep({
      key: transform({ input }, ({ input }) => `lab-import-${input.import_id}`),
    })
    const result = transform({ done, applied, plan }, ({ done, applied, plan }) => ({
      import_id: done.import_id,
      counts: done.counts,
      applied: applied.applied,
      skipped: plan.skipped,
    }))
    return new WorkflowResponse(result)
  }
)

export type RollbackLabImportInput = {
  import_id: string
  actor_id: string | null
}

export const rollbackLabImportWorkflow = createWorkflow(
  "rollback-lab-import",
  (input: RollbackLabImportInput) => {
    acquireLockStep({
      key: transform({ input }, ({ input }) => `lab-import-${input.import_id}`),
      timeout: 5,
      ttl: 120,
    })
    const planned = planImportRollbackStep({ import_id: input.import_id })
    const report = executeImportRollbackStep(
      transform({ planned }, ({ planned }) => ({
        changes: planned.changes,
      }))
    )
    const marked = markImportRolledBackStep(
      transform({ input, report }, ({ input, report }) => ({
        import_id: input.import_id,
        actor_id: input.actor_id,
        report,
      }))
    )
    releaseLockStep({
      key: transform({ input }, ({ input }) => `lab-import-${input.import_id}`),
    })
    return new WorkflowResponse(marked)
  }
)
