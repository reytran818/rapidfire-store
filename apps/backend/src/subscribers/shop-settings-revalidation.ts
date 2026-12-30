import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SHOP_SETTINGS_CHANGED_EVENT } from "../lib/shop-settings/revalidate"
import { PUBLIC_KINDS } from "../lib/shop-settings/public-kinds"
import { REVALIDATION_QUEUE, type DeliveryQueue } from "../lib/storefront-revalidation/queue"

// A public shop setting changed (contact details, the New window, the dashboard blocks, the order minimum). The shop expires
// its `shop-settings` data tag and the few pages that show it; it never sweeps the catalog for this. Same queue and retry
// as the catalog changes (docs/storefront-revalidation.md). Off until both servers have matching secrets and an origin.
export default async function shopSettingsRevalidation({ event, container }: SubscriberArgs<{ kinds?: unknown }>) {
  const secret = process.env.REVALIDATE_SECRET
  const target = process.env.STOREFRONT_REVALIDATE_URL
  if (!secret || secret.length < 32 || !target) return
  const kinds = (Array.isArray(event.data?.kinds) ? event.data.kinds : []).filter(
    (k): k is (typeof PUBLIC_KINDS)[number] => (PUBLIC_KINDS as readonly string[]).includes(k as string)
  )
  if (!kinds.length) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const queue = container.resolve<DeliveryQueue>(REVALIDATION_QUEUE)
    await queue.enqueue(Array.from(new Set(kinds)).map((id) => ({ name: SHOP_SETTINGS_CHANGED_EVENT, id })))
  } catch {
    logger.warn("[shop-settings-revalidation] enqueue failed")
    throw new Error("Shop settings revalidation enqueue failed")
  }
}

export const config: SubscriberConfig = {
  event: SHOP_SETTINGS_CHANGED_EVENT,
  context: { subscriberId: "shop-settings-revalidation" },
}
