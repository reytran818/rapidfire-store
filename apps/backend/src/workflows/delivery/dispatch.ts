import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { dispatchOrder, type DispatchInput } from "../../lib/delivery/dispatch"

const dispatchDeliveryOrderStep = createStep(
  "dispatch-delivery-order",
  async (input: DispatchInput, { container }) => {
    return new StepResponse(await dispatchOrder(container, input))
  },
)
export const dispatchDeliveryWorkflow = createWorkflow(
  "dispatch-delivery",
  (input: DispatchInput) =>
    new WorkflowResponse(dispatchDeliveryOrderStep(input)),
)
