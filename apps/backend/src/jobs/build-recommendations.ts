import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { rebuildSnapshot } from "../lib/recommendations/snapshot-store"

// Rebuilds the recommendation snapshot (catalog index, popularity, item-to-item
// co-occurrence from paid orders) and stores it, so the store endpoints answer
// from the precomputed copy. Logs counts only, never customers or orders.
export default async function buildRecommendations(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const started = Date.now()
  try {
    const snapshot = await rebuildSnapshot(container)
    logger.info(
      `[recommendations] snapshot built in ${Date.now() - started} ms: ` +
        `${Object.keys(snapshot.products).length} products, ` +
        `${snapshot.paid_order_count} paid orders, ` +
        `${Object.keys(snapshot.co).length} products with co-purchase pairs`
    )
  } catch (error) {
    logger.error(`[recommendations] snapshot build failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "build-recommendations",
  schedule: "*/30 * * * *",
}
