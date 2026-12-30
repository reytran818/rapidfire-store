import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { emitDealChanged } from "../lib/deals/revalidate"
import type { ComparisonSettings } from "../lib/pricing-rules/compare-sizes"
import { DEALS_MODULE } from "../modules/deals"
import type DealsModuleService from "../modules/deals/service"

const saveSizeComparisonStep = createStep("save-size-comparison", async (input: ComparisonSettings, { container }) => {
  const service = container.resolve<DealsModuleService>(DEALS_MODULE)
  const saved = await service.saveSizeComparison(input)
  await emitDealChanged(container, "compare-sizes")
  return new StepResponse(saved)
})

export const saveSizeComparisonWorkflow = createWorkflow("save-size-comparison", (input: ComparisonSettings) => {
  return new WorkflowResponse(saveSizeComparisonStep(input))
})
