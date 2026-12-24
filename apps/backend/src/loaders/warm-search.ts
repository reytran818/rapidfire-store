import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { refreshCatalogNow } from "../lib/search/catalog"
import { createSearchDb } from "../lib/search/service-db"
import { getSnapshot as getRecommendationSnapshot } from "../lib/recommendations/snapshot-store"

// Warms the two read-heavy snapshots once at boot, so the first shopper after a restart or deploy does
// not pay for the first build (a smart-search index refresh is 100-250 ms, the recommendation snapshot
// about a second):
//   - smart search: refreshes the search document table and builds the vocabulary / type-ahead snapshot;
//   - recommendations: adopts the stored snapshot (the 30 minute job writes it), building one only when
//     there is none.
// Wait briefly for search, then allow readiness even if a database operation stalls.
// Recommendation warm-up stays deferred. Scripts, dedicated workers and tests skip it.

const WARM_DELAY_MS = 5_000
const STARTUP_WAIT_MS = 5_000

function isServerProcess(): boolean {
  if (process.env.NODE_ENV === "test" || process.env.JEST_WORKER_ID || process.env.MEDUSA_WORKER_MODE === "worker") {
    return false
  }
  return process.argv[2] === "start" || process.argv[2] === "develop"
}

export default async function warmSearch(container: MedusaContainer): Promise<void> {
  if (!isServerProcess()) {
    return
  }
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
    info: (message: string) => void
    warn: (message: string) => void
  }
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    const started = Date.now()
    const db = createSearchDb(container)
    // Attach failure handling before racing the deadline, including late rejection.
    const refresh = refreshCatalogNow(db)
      .then(() => { logger.info(`[smart-search] catalog snapshot warmed in ${Date.now() - started} ms`) })
      .catch((error) => { logger.warn(`[warm-up] ${error instanceof Error ? error.message : String(error)}`) })
    await Promise.race([
      refresh,
      new Promise<void>((resolve) => {
        deadline = setTimeout(() => {
          logger.warn("[warm-up] search startup deadline reached; refresh continues in background")
          resolve()
        }, STARTUP_WAIT_MS)
        deadline.unref?.()
      }),
    ])
  } catch (error) {
    logger.warn(`[warm-up] ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    if (deadline) clearTimeout(deadline)
  }
  const timer = setTimeout(() => {
    void (async () => {
      try {
        const recoStarted = Date.now()
        await getRecommendationSnapshot(container)
        logger.info(`[recommendations] snapshot ready in ${Date.now() - recoStarted} ms`)
      } catch (error) {
        logger.warn(`[warm-up] ${error instanceof Error ? error.message : String(error)}`)
      }
    })()
  }, WARM_DELAY_MS)
  timer.unref?.()
}
