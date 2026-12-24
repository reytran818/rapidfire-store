import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { catalogChangeEvents, salesChannelMembershipEvents } from "../lib/storefront-revalidation/events"
import { REVALIDATION_QUEUE, type DeliveryQueue } from "../lib/storefront-revalidation/queue"

export default async function storefrontRevalidation({ event, container }: SubscriberArgs<{ id?: string | string[] }>) {
  const secret = process.env.REVALIDATE_SECRET
  const target = process.env.STOREFRONT_REVALIDATE_URL
  // Disabled until both servers have matching secrets and an explicit origin URL.
  if (!secret || secret.length < 32 || !target) return
  const value = event.data?.id
  const ids = Array.from(new Set((Array.isArray(value) ? value : [value])
    .filter((id): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]{1,120}$/.test(id))))
  // Attach events may omit ids; detach ids may no longer resolve to a live link.
  if (!ids.length && salesChannelMembershipEvents.includes(event.name)) ids.push("catalog_membership")
  if (!ids.length) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const queue = container.resolve<DeliveryQueue>(REVALIDATION_QUEUE)
    await queue.enqueue(ids.map((id) => ({ name: event.name, id })))
  } catch {
    logger.warn("[catalog-revalidation] enqueue failed")
    throw new Error("Catalog revalidation enqueue failed")
  }
}

export const config: SubscriberConfig = {
  event: catalogChangeEvents,
  context: { subscriberId: "storefront-revalidation" },
}
