import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { applyLockedImport, rollbackLockedImport } from "../../lib/inventory/restock/locked-write"

export type ApplyStockImportInput = { import_id: string; rows: number[]; actor_id: string | null }
export type RollbackStockImportInput = { import_id: string; actor_id: string | null }

// The write step owns the inventory locks from live validation to ledger write.
// Failed writes compensate inside the step while the same locks are still held.
const apply = createStep("apply-locked-stock-import", async (input: ApplyStockImportInput, { container }) =>
  new StepResponse(await applyLockedImport(container, input)))

const rollback = createStep("rollback-locked-stock-import", async (input: RollbackStockImportInput, { container }) =>
  new StepResponse(await rollbackLockedImport(container, input)))

export const applyStockImportWorkflow = createWorkflow("apply-stock-import", (input: ApplyStockImportInput) =>
  new WorkflowResponse(apply(input)))

export const rollbackStockImportWorkflow = createWorkflow("rollback-stock-import", (input: RollbackStockImportInput) =>
  new WorkflowResponse(rollback(input)))
