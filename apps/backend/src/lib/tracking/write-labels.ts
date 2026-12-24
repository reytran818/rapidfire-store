import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import type { LabelRow } from "./customer-tracking"

/**
 * Writes a shipment's labels and the customer-visible `tracking` entry on the FULFILLMENT (the same fields the
 * shipment-tracking-link subscriber fills). This is shipment data the customer is meant to see; staff notes never go here
 * (they live in the staff module), which is why this write is kept out of lib/staff.
 */
export async function writeShipmentTracking(
  container: Pick<MedusaContainer, "resolve">,
  fulfillmentId: string,
  labels: LabelRow[],
  customerMetadata: Record<string, unknown>
): Promise<void> {
  const service = container.resolve(Modules.FULFILLMENT) as {
    updateFulfillment: (id: string, input: Record<string, unknown>) => Promise<unknown>
  }
  await service.updateFulfillment(fulfillmentId, {
    labels: labels.map((l) => ({
      ...(l.id ? { id: l.id } : {}),
      tracking_number: l.tracking_number,
      tracking_url: l.tracking_url,
      label_url: l.label_url ?? "",
    })),
    metadata: customerMetadata,
  })
}
