import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { publishedAtWriter, stampPublishedAt } from "../lib/catalog/published-at"

// Stamps `metadata.published_at` on a product's first publish (see lib/catalog/published-at.ts). The event carries
// only the id, so the product is read again: the status it has now decides. The write is a compare-and-set on that one
// key, so it cannot lose a concurrent metadata edit; the event is sent again only after a write that happened, and the
// next pass finds the date and writes nothing, so it does not loop. Products published before this existed are dated by
// migration-scripts/backfill-published-at.ts at `db:migrate`.
export default async function productPublishedAt({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const productService = container.resolve(Modules.PRODUCT)
  const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  const wrote = await stampPublishedAt(productService as never, publishedAtWriter(db as never), event.data.id, () => new Date())
  if (!wrote) return
  // The catalog caches and the search index were told about the publish before the date existed.
  await container.resolve(Modules.EVENT_BUS).emit({ name: "product.updated", data: { id: event.data.id } })
}

export const config: SubscriberConfig = {
  event: ["product.created", "product.updated"],
}
