import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { isStaleRunning } from "../../lib/ai/coa/budget"
import { listingService, loadGeneration } from "./shared"

// Small log updates: staff discard a draft (bulk queue; also a row stuck in
// "running" past the stale window), or confirm they have
// reviewed a draft product's photo compliance warnings (checklist item).
// Rows are never deleted.

export const discardListingGenerationStep = createStep(
  "discard-listing-generation",
  async (input: { generation_id: string }, { container }) => {
    const row = await loadGeneration(container, input.generation_id)
    if (row.status === "applied") {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This draft was already saved to a product.")
    }
    const stuck = isStaleRunning(row, new Date())
    if (row.status === "running" && !stuck) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This draft is still being generated.")
    }
    if (stuck) {
      // Past the stale window its call cannot still be running. It may have
      // been billed, so the reservation is kept as its cost.
      await listingService(container).updateListingGenerations({
        id: row.id,
        status: "discarded",
        cost_usd: Math.max(row.cost_usd ?? 0, row.reserved_usd ?? 0),
        reserved_usd: 0,
        error_code: "interrupted",
        error: "Discarded after it did not finish.",
      } as never)
    } else if (row.status !== "discarded") {
      await listingService(container).updateListingGenerations({ id: row.id, status: "discarded" } as never)
    }
    return new StepResponse({ id: row.id, status: "discarded" }, { id: row.id, status: row.status, stuck })
  },
  async (previous, { container }) => {
    // A stuck row stays closed: its reservation must not come back.
    if (previous && previous.status !== "discarded" && !previous.stuck) {
      await listingService(container).updateListingGenerations({ id: previous.id, status: previous.status } as never)
    }
  }
)

export const listingDiscardGenerationWorkflow = createWorkflow(
  "listing-discard-generation",
  (input: { generation_id: string }) => new WorkflowResponse(discardListingGenerationStep(input))
)

export const markListingWarningsReviewedStep = createStep(
  "mark-listing-warnings-reviewed",
  async (input: { generation_id: string; actor_id: string | null }, { container }) => {
    const row = await loadGeneration(container, input.generation_id)
    if (row.warnings_reviewed_at) {
      return new StepResponse({ id: row.id, warnings_reviewed_at: row.warnings_reviewed_at }, null)
    }
    const now = new Date()
    await listingService(container).updateListingGenerations({
      id: row.id,
      warnings_reviewed_by: input.actor_id,
      warnings_reviewed_at: now,
    } as never)
    return new StepResponse({ id: row.id, warnings_reviewed_at: now as Date | string }, row.id)
  },
  async (id, { container }) => {
    if (id) {
      await listingService(container).updateListingGenerations({ id, warnings_reviewed_by: null, warnings_reviewed_at: null } as never)
    }
  }
)

export const listingMarkWarningsReviewedWorkflow = createWorkflow(
  "listing-mark-warnings-reviewed",
  (input: { generation_id: string; actor_id: string | null }) => new WorkflowResponse(markListingWarningsReviewedStep(input))
)
