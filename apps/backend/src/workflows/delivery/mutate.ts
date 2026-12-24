import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { assertDeliveryWindow, deliveryService } from "../../lib/delivery/guard"
import { reselectDeliveryWindow } from "../../lib/delivery/reselection"
import { deliverySettingsSchema } from "../../lib/delivery/windows"
import type { DeliveryMutation } from "../../modules/delivery/service"

const mutateDeliveryStep = createStep(
  "mutate-delivery",
  async (input: DeliveryMutation, { container }) => {
    const service = deliveryService(container)
    if (input.action === "reserve" || input.action === "release")
      return new StepResponse(await reselectDeliveryWindow(container, input))
    return new StepResponse(await service.mutate(input))
  },
)
export const mutateDeliveryWorkflow = createWorkflow(
  "mutate-delivery",
  (input: DeliveryMutation) => new WorkflowResponse(mutateDeliveryStep(input)),
)

const saveDeliverySettingsStep = createStep(
  "save-delivery-settings",
  async (input: { data: unknown; actor: string | null }, { container }) => {
    return new StepResponse(
      await deliveryService(container).replaceSettings(
        deliverySettingsSchema.parse(input.data),
        input.actor,
      ),
    )
  },
)
export const saveDeliverySettingsWorkflow = createWorkflow(
  "save-delivery-settings",
  (input: { data: unknown; actor: string | null }) =>
    new WorkflowResponse(saveDeliverySettingsStep(input)),
)

const bindDeliveryPaymentStep = createStep(
  "bind-delivery-payment",
  async (input: { cart_id: string }, { container }) => {
    await assertDeliveryWindow(container, input.cart_id, true)
    return new StepResponse(null)
  },
)
export const bindDeliveryPaymentWorkflow = createWorkflow(
  "bind-delivery-payment",
  (input: { cart_id: string }) =>
    new WorkflowResponse(bindDeliveryPaymentStep(input)),
)
