import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { backfillAllPublishedAt, publishedAtWriter } from "../lib/catalog/published-at"

// Runs once per file name inside `medusa db:migrate`, so on every deploy it happens BEFORE the new backend (and the
// `product-published-at` subscriber) starts. Gives each already-published product without `metadata.published_at`
// its creation date, so an edit after deploy cannot make old stock look New. Idempotent; other metadata is kept.
// A product drafted long ago and published shortly before deploy is dated by its creation, so it will not show as New.
export default async function backfillPublishedAtMigration({ container }: { container: MedusaContainer }) {
  // Dating by creation changes nothing a shopper sees (that is already the fallback), so no event is sent per product.
  const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  const result = await backfillAllPublishedAt(container.resolve(Modules.PRODUCT) as never, publishedAtWriter(db as never), true)
  if (result.failed > 0) console.warn(`[published-at] backfill: ${result.failed} product(s) could not be dated and keep the creation-date fallback`)
}
