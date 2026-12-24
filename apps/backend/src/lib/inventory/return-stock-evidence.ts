import { WorkflowManager, type WorkflowDefinition, type WorkflowStepHandlerArguments } from "@medusajs/framework/orchestration"
import type { IOrderModuleService } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { confirmReturnReceiveWorkflow } from "@medusajs/medusa/core-flows"

const evidenceStep = "record-return-inventory-receipt"
const inventoryStep = "adjust-inventory-levels-step"

type AdjustedLevel = { inventory_item_id: string; location_id: string; stocked_quantity: number }

/**
 * Medusa confirms the order change in parallel with the inventory write. Add a
 * compensated step AFTER its inventory step, so a receipt alone never proves a
 * stock increase. Store only inventory IDs and quantities on that exact change.
 * Recheck these installed step names and response envelopes on Medusa upgrades.
 */
export function installReturnStockEvidence() {
  const id = confirmReturnReceiveWorkflow.getName()
  const workflow = WorkflowManager.getWorkflow(id) as WorkflowDefinition
  if (workflow.handlers_.has(evidenceStep)) return
  if (!workflow.handlers_.has(inventoryStep) || !workflow.handlers_.has("order-change-query")) {
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Return inventory evidence does not match the installed workflow.")
  }
  const stepOutput = (args: WorkflowStepHandlerArguments, name: string) =>
    (args.invoke[name] as { output?: { output?: unknown; compensateInput?: unknown } } | undefined)?.output
  const changeId = (args: WorkflowStepHandlerArguments): string => {
    const id = (stepOutput(args, "order-change-query")?.output as { id?: string } | undefined)?.id
    if (!id) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Return inventory evidence is missing its order change.")
    return id
  }
  const flow = WorkflowManager.getTransactionDefinition(id).insertActionAfter(inventoryStep, evidenceStep)
  WorkflowManager.update(id, flow, new Map([[evidenceStep, {
    invoke: async (args: WorkflowStepHandlerArguments) => {
      const output = stepOutput(args, inventoryStep)
      const levels = output?.output as AdjustedLevel[] | undefined
      const adjustments = output?.compensateInput as Array<{ inventory_item_id: string; location_id: string; adjustment: number }> | undefined
      if (!Array.isArray(levels) || !Array.isArray(adjustments)) {
        throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Return inventory evidence is missing its completed adjustment.")
      }
      const receipt = levels.map((level) => ({
        inventory_item_id: level.inventory_item_id,
        location_id: level.location_id,
        stocked: Number(level.stocked_quantity),
        quantity: -adjustments.filter((a) => a.inventory_item_id === level.inventory_item_id && a.location_id === level.location_id)
          .reduce((sum, a) => sum + Number(a.adjustment), 0),
      }))
      await args.container.resolve<IOrderModuleService>(Modules.ORDER).updateOrderChanges({
        id: changeId(args), metadata: { inventory_receipt: { levels: receipt } },
      })
    },
    compensate: async (args: WorkflowStepHandlerArguments) => {
      await args.container.resolve<IOrderModuleService>(Modules.ORDER).updateOrderChanges({
        id: changeId(args), metadata: { inventory_receipt: null },
      })
    },
  }]]), workflow.options, workflow.requiredModules, workflow.optionalModules)
}
