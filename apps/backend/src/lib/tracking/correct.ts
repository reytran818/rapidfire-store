import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { buildCustomerTracking } from "./customer-tracking"

type Label = { tracking_number: string; tracking_url: string; label_url: string }
type Fulfillment = {
  id: string
  meta: Record<string, unknown> | null
  labels: Array<{ id: string; tracking_number: string; tracking_url: string; label_url: string }>
}

/**
 * Tracking correction on a fulfillment that already shipped. Adds the label (or, with `replace`, makes it the only one) through
 * the fulfillment module and refreshes the customer-visible tracking list the same way the shipment subscriber does.
 * It sends no email: the shipped email already went (or was suppressed with no_notification) and a second one would confuse.
 * The fulfillment module deletes labels missing from the list, so kept labels are passed with all their fields, as the shipment subscriber does.
 */
export async function correctTracking(container: Pick<MedusaContainer, "resolve">, fulfillment: Fulfillment, label: Label, replace: boolean): Promise<void> {
  const kept = replace ? [] : fulfillment.labels
  const plan = buildCustomerTracking([...kept, { id: "", ...label }], fulfillment.meta)
  const service = container.resolve(Modules.FULFILLMENT) as { updateFulfillment: (id: string, input: Record<string, unknown>) => Promise<unknown> }
  await service.updateFulfillment(fulfillment.id, {
    labels: plan.labels.map((l) => (l.id ? { id: l.id, tracking_number: l.tracking_number, tracking_url: l.tracking_url, label_url: l.label_url ?? "" } : { tracking_number: l.tracking_number, tracking_url: l.tracking_url, label_url: l.label_url ?? "" })),
    metadata: plan.metadata,
  })
}
