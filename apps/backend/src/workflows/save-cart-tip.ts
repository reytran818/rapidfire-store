import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import type { CartTipSettings } from "../lib/pricing-rules/cart-tip-settings"
import { DEALS_MODULE } from "../modules/deals"
import type DealsModuleService from "../modules/deals/service"

const saveCartTipStep = createStep("save-cart-tip", async (input: CartTipSettings, { container }) => {
  const service = container.resolve<DealsModuleService>(DEALS_MODULE)
  return new StepResponse(await service.saveCartTip(input))
})

export const saveCartTipWorkflow = createWorkflow({ name: "save-cart-tip", store: false }, (input: CartTipSettings) => {
  return new WorkflowResponse(saveCartTipStep(input))
})
