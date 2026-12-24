import type { IPricingModuleService, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { Db } from "./db"

/** Keep Medusa pricing available on every writer, including its transaction. */
export function createSearchDb(container: Pick<MedusaContainer, "resolve">): Db {
  const calculatePrices: IPricingModuleService["calculatePrices"] = (filters, context) =>
    container.resolve<IPricingModuleService>(Modules.PRICING).calculatePrices(filters, context)
  const wrap = (source: Db): Db => ({
    raw: (sql, bindings) => source.raw(sql, bindings),
    calculatePrices,
    ...(source.transaction ? { transaction: <T>(work: (tx: Db) => Promise<T>) => source.transaction!((tx) => work(wrap(tx))) } : {}),
  })
  return wrap(container.resolve<Db>(ContainerRegistrationKeys.PG_CONNECTION))
}
