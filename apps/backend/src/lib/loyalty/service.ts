import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { LOYALTY_MODULE } from "../../modules/loyalty"
import type LoyaltyModuleService from "../../modules/loyalty/service"
import type { LoyaltyAccountRecord } from "../../modules/loyalty/service"

export type Scope = Pick<MedusaContainer, "resolve">

export function loyaltyService(scope: Scope): LoyaltyModuleService {
  return scope.resolve<LoyaltyModuleService>(LOYALTY_MODULE)
}

type Logger = { info(m: string): void; warn(m: string): void; error(m: string): void }

export function loggerOf(scope: Scope): Logger {
  try {
    return scope.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  } catch {
    return console
  }
}

/** The reference carried by the cart/order credit line that is store credit (other credit lines, e.g. refunds, are not ours). */
export const STORE_CREDIT_REFERENCE = "store-credit"

/** Ledger reasons, in the words the storefront and admin show. */
export const LEDGER_REASON_LABELS: Record<string, string> = {
  friend_earned: "Referral points earned",
  friend_reversed: "Referral points reversed",
  opening_balance: "Opening balance",
  earned: "Cash back earned",
  earn_reversed: "Cash back reversed (refund or cancellation)",
  redeemed: "Used at checkout",
  redeem_restored: "Returned (order cancelled)",
  admin_adjustment: "Adjustment by Rapid Fire",
}

/** The customer's account, created (and linked to the customer) on first use. */
export async function ensureAccount(scope: Scope, customerId: string): Promise<LoyaltyAccountRecord> {
  const service = loyaltyService(scope)
  const { account } = await service.getOrCreate({ customer_id: customerId })
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{ data: Array<{ loyalty_account?: { id?: string } | null }> }>
  }
  const { data } = await query.graph({ entity: "customer", fields: ["id", "loyalty_account.id"], filters: { id: customerId } })
  if (data[0] && !data[0].loyalty_account) {
    const link = scope.resolve(ContainerRegistrationKeys.LINK) as { create: (d: Record<string, unknown>) => Promise<unknown> }
    await link.create({
      [Modules.CUSTOMER]: { customer_id: customerId },
      [LOYALTY_MODULE]: { loyalty_account_id: account.id },
    })
  }
  return account
}

/** The customer's account when one exists (never creates). */
export async function findAccount(scope: Scope, customerId: string): Promise<LoyaltyAccountRecord | null> {
  const [account] = await loyaltyService(scope).listLoyaltyAccounts({ customer_id: customerId }, { take: 1 })
  return (account as LoyaltyAccountRecord | undefined) ?? null
}
