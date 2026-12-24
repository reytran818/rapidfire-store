import { withDataWriteLock } from "../data-requests/writer-guard"
import type { MedusaContainer } from "@medusajs/framework/types"
import { AFFILIATE_MODULE } from "../../modules/affiliate"
import type AffiliateModuleService from "../../modules/affiliate/service"

export type Scope = Pick<MedusaContainer, "resolve">

export function affiliateService(scope: Scope): AffiliateModuleService {
  return scope.resolve<AffiliateModuleService>(AFFILIATE_MODULE)
}

/** Bind generated module CRUD calls to one transaction while order graph reads stay in their own module. */
export async function withAffiliateTransaction<T>(scope: Scope, affiliateId: string, run: (scope: Scope) => Promise<T>): Promise<T> {
  const service = affiliateService(scope)
  const transaction = () => service.withFinancialTransaction(affiliateId, async (context) => {
    // The framework marker is metadata, not a second DTO for the erasure writer guard.
    const transactionContext = { ...context }
    Object.defineProperty(transactionContext, "__type", { enumerable: false, writable: true, configurable: true })
    const transactional = new Proxy(service, {
      get(target, property) {
        const value = Reflect.get(target, property)
        if (property === "getSettings") return () => target.getSettings(transactionContext)
        if (typeof property === "string" && /^(list|create|update)Affiliate/.test(property) && typeof value === "function") {
          return (...args: unknown[]) => {
            args[property.startsWith("list") ? 2 : 1] = transactionContext
            return value.apply(target, args)
          }
        }
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    return run({ resolve: ((key: string) => key === AFFILIATE_MODULE ? transactional : scope.resolve(key)) as Scope["resolve"] })
  })
  // Preserve lock ordering with the installed erasure write guards: writer boundary, then money transaction.
  let hasWriterLock = false
  try { hasWriterLock = !!scope.resolve("locking") } catch { /* Isolated module tests have no locking module. */ }
  return hasWriterLock ? withDataWriteLock(scope, transaction) : transaction()
}
