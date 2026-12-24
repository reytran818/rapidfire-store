import type { MedusaContainer } from "@medusajs/framework/types"
import { CATALOG_HEALTH_MODULE } from "../../modules/catalog-health"
import type CatalogHealthModuleService from "../../modules/catalog-health/service"
import { weekKey } from "../forecasting/brief"
import { evaluateCatalogHealth } from "./evaluate"
import { buildSnapshot } from "./history"
import { loadHealthProducts } from "./load"

export const catalogHealthService = (container: MedusaContainer) =>
  container.resolve(CATALOG_HEALTH_MODULE) as unknown as CatalogHealthModuleService

/**
 * Stores this week's summary once (the week is the Los Angeles Monday, `weekKey`). A week already stored is left as it
 * is, so retries and two processes never write twice (the unique index refuses a race). Returns what happened.
 */
export async function recordWeeklySnapshot(container: MedusaContainer, now: number): Promise<"recorded" | "exists"> {
  const service = catalogHealthService(container)
  const key = weekKey(now)
  const existing = (await service.listCatalogHealthSnapshots({ week_key: key }, { select: ["id"], take: 1 })) as unknown[]
  if (existing.length) return "exists"
  const products = await loadHealthProducts(container)
  const data = buildSnapshot(evaluateCatalogHealth(products), evaluateCatalogHealth(products, { status: "draft" }), key, new Date(now))
  try {
    await service.createCatalogHealthSnapshots(data as never)
  } catch (error) {
    // A concurrent process stored the same week first.
    const again = (await service.listCatalogHealthSnapshots({ week_key: key }, { select: ["id"], take: 1 })) as unknown[]
    if (again.length) return "exists"
    throw error
  }
  return "recorded"
}
