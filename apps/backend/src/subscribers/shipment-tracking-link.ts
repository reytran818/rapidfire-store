import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { buildCustomerTracking } from "../lib/tracking/customer-tracking"

// Gives every shipment a working tracking link the customer can see (parity O20).
//
// Medusa's "Mark as shipped" form takes a tracking number and an optional link (it sends "#" when left empty), and
// the store order API does not return shipment labels at all. On shipment.created this:
//  1. fills a missing or unsafe label link from the carrier's public tracking page, and
//  2. copies [{ number, url, carrier }] to `fulfillment.metadata.tracking`, which the store API does return
//     (`order.fulfillments[].metadata.tracking`) and the account order page and confirmation page render.
// The shipped email resolves the same link itself (lib/email/order-emails.ts), so it never waits on this subscriber.
export default async function shipmentTrackingLink({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { warn(m: string): void }
  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
      graph: (a: { entity: string; fields: string[]; filters: Record<string, unknown> }) => Promise<{
        data: Array<{
          id: string
          metadata?: Record<string, unknown> | null
          labels?: Array<{ id: string; tracking_number: string; tracking_url: string; label_url: string }>
        }>
      }>
    }
    const { data: rows } = await query.graph({
      entity: "fulfillment",
      fields: ["id", "metadata", "labels.id", "labels.tracking_number", "labels.tracking_url", "labels.label_url"],
      filters: { id: data.id },
    })
    const fulfillment = rows[0]
    if (!fulfillment) {
      return
    }
    const plan = buildCustomerTracking(fulfillment.labels ?? [], fulfillment.metadata ?? null)
    if (!plan.labelsChanged && !plan.metadataChanged) {
      return
    }
    const service = container.resolve(Modules.FULFILLMENT) as {
      updateFulfillment: (id: string, input: Record<string, unknown>) => Promise<unknown>
    }
    await service.updateFulfillment(data.id, {
      ...(plan.labelsChanged
        ? { labels: plan.labels.map((l) => ({ id: l.id, tracking_number: l.tracking_number, tracking_url: l.tracking_url, label_url: l.label_url ?? "" })) }
        : {}),
      ...(plan.metadataChanged ? { metadata: plan.metadata } : {}),
    })
  } catch (error) {
    logger.warn(`[tracking] could not fill the tracking link for fulfillment ${data.id}: ${(error as Error).message?.slice(0, 200)}`)
  }
}

export const config: SubscriberConfig = {
  event: "shipment.created",
  context: { subscriberId: "shipment-tracking-link" },
}
