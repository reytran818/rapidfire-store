import { MedusaError } from "@medusajs/framework/utils"
import { AsyncLocalStorage } from "node:async_hooks"
import { createHash } from "node:crypto"
import { SOURCES } from "./inventory"
import { assertIngestionAllowed } from "./erasure-state"
import type { Scope } from "./engine"
import { isFinancialLedgerMetadata } from "./privacy"
import type { Row } from "./privacy"

// Context is only a reentrancy marker. The lock and tombstones are shared by the database/Redis providers.
const erasureContext = new AsyncLocalStorage<{ active: boolean }>()
const writerContext = new AsyncLocalStorage<{ active: boolean; pending: Set<Promise<unknown>> }>()
async function inContext<T>(context: AsyncLocalStorage<{ active: boolean }>, job: () => Promise<T>): Promise<T> {
  const state = { active: true }
  try { return await context.run(state, job) }
  finally { state.active = false }
}
export const allowErasureWrites = <T>(job: () => Promise<T>) => inContext(erasureContext, job)

/** For every key a customer may have to wait for. Redis renews a lease three times within it, for as long as the work runs. So
 * it only counts when the process that holds the key dies: until it is over, that cart, that item or the whole shop stands still. */
export const LOCK_LEASE_SECONDS = 60

/** A mail holds one of these instead of the shop's key: it waits for the mail service, up to half a minute when that is
 * down, and every cart write would wait with it. An erasure takes them all, so it still excludes every writer. */
export const MAIL_KEYS = [..."0123456789abcdef"].map((digit) => `data-requests:mail:${digit}`)

/** The same for a payment session or a customer's account at the card company: the payment service asks that company while
 * it makes or changes one, for up to ten seconds when it does not answer. */
export const PAYMENT_KEYS = MAIL_KEYS.map((key) => key.replace(":mail:", ":payment:"))
const ASKS_THE_CARD_COMPANY = new Set(["PaymentSessions", "AccountHolders"])
const paymentKey = (first: any) =>
  PAYMENT_KEYS[parseInt(createHash("sha256").update(String(first?.id ?? first?.context?.customer?.id ?? first)).digest("hex")[0], 16)]

/** For sending to one address, and for a change to what that address may be sent: the two never overlap. */
export function withMailLock<T>(scope: Scope, address: string, job: () => Promise<T>): Promise<T> {
  const digit = createHash("sha256").update(address.trim().toLowerCase()).digest("hex")[0]
  return withDataWriteLock(scope, job, `data-requests:mail:${digit}`)
}

// Acquire the global boundary before any customer/cart/recipient lock, including HTTP handlers and senders.
export async function withDataWriteLock<T>(scope: Scope, job: () => Promise<T>, key = "data-requests"): Promise<T> {
  const inherited = writerContext.getStore()
  if (inherited?.active) {
    const work = Promise.resolve().then(job)
    inherited.pending.add(work)
    work.then(() => inherited.pending.delete(work), () => inherited.pending.delete(work))
    return work
  }
  return scope.resolve("locking").execute(key, async () => {
    const state = { active: true, pending: new Set<Promise<unknown>>() }
    return writerContext.run(state, async () => {
      try { return await job() }
      finally {
        // A handler can start a child write without awaiting it. Do not release its shared lock while
        // that child still has authority to write. Callbacks starting later acquire a fresh lock.
        while (state.pending.size) await Promise.allSettled([...state.pending])
        state.active = false
      }
    })
  }, { timeout: 10, expire: LOCK_LEASE_SECONDS })
}
const guarded = Symbol("erasure-write-guard")
const CONTEXT_FIELDS = new Set(["manager", "transactionManager", "messageAggregator", "eventGroupId", "requestId"])

// These mutations preserve financial reconciliation of retained rows. They never accept profile text,
// buyer links, codes, unreviewed metadata or future columns. Ordinary writes still check every old and new link.
const REFERRAL_MONEY_FIELDS = new Set(["id", "commission_amount", "refunded_ratio", "paid_at", "eligible_at", "approved_at", "status", "payout_id", "paid_out_amount", "clawback_settled_amount"])
const LEDGER_MONEY_FIELDS = new Set(["affiliate_id", "referral_id", "payout_id", "kind", "amount", "currency_code", "reason", "created_by", "idempotency_key"])
const FINANCIAL_REASONS = new Set(["accrual", "refund", "cancellation", "recalculated", "payout", "clawback"])
function financialMutation(module: string, entity: string, verb: string, row: Row): boolean {
  if (module === "loyalty" && entity === "LoyaltyLedgerEntries" && verb === "create") {
    const fields = ["account_id", "delta_points", "delta_credit_cents", "delta_clawback_cents", "idempotency_key", "reason", "legacy_ref", "metadata"]
    if (row.legacy_ref != null || Object.keys(row).some((field) => !fields.includes(field))) return false
    const { legacy_ref: _legacyRef, ...movement } = row
    return financialAdjustment(movement)
  }
  if (module === "loyalty" && verb === "update") {
    const fields = entity === "LoyaltyEarnings" ? ["id", "status", "target_cents", "applied_cents", "seq"] : entity === "LoyaltyAccounts" ? ["id", "store_credit_cents", "points_balance", "clawback_cents"] : []
    if (!fields.length || typeof row.id !== "string" || Object.keys(row).some((field) => !fields.includes(field))) return false
    return Object.entries(row).every(([field, value]) => field === "id" || (field === "status" ? ["pending", "available", "reversed"].includes(value) : typeof value === "number" && Number.isSafeInteger(value)))
  }
  if (module !== "affiliate") return false
  if (entity === "AffiliateReferrals" && verb === "update") {
    if (typeof row.id !== "string" || !row.id || Object.keys(row).some((field) => !REFERRAL_MONEY_FIELDS.has(field))) return false
    for (const field of ["commission_amount", "refunded_ratio", "paid_out_amount", "clawback_settled_amount"]) if (field in row && (typeof row[field] !== "number" || !Number.isFinite(row[field]))) return false
    if ("status" in row && !["pending", "approved", "paid", "reversed", "rejected"].includes(row.status)) return false
    for (const field of ["paid_at", "eligible_at", "approved_at"]) if (row[field] != null && !Number.isFinite(new Date(row[field]).getTime())) return false
    return !row.payout_id || /^[A-Za-z0-9_-]+$/.test(row.payout_id)
  }
  if (entity === "AffiliateLedgerEntries" && verb === "create") {
    return Object.keys(row).every((field) => LEDGER_MONEY_FIELDS.has(field)) &&
      FINANCIAL_REASONS.has(row.reason) && ["accrual", "adjustment", "payout"].includes(row.kind) &&
      typeof row.amount === "number" && Number.isFinite(row.amount) && /^[a-z]{3}$/.test(row.currency_code) &&
      /^(accrual|adjustment|payout|clawback):[A-Za-z0-9_-]+(?::[0-9]+)?$/.test(row.idempotency_key) &&
      ["affiliate_id", "referral_id", "payout_id", "created_by"].every((field) => row[field] == null || (typeof row[field] === "string" && /^[A-Za-z0-9_-]+$/.test(row[field])))
  }
  return false
}

function financialAdjustment(row: Row): boolean {
  const fields = ["account_id", "delta_points", "delta_credit_cents", "delta_clawback_cents", "clawback_mode", "restore_shortfall_cents", "idempotency_key", "reason", "metadata"]
  return row && Object.keys(row).every((field) => fields.includes(field)) &&
    typeof row.account_id === "string" && /^[A-Za-z0-9_-]+$/.test(row.account_id) &&
    ((["earned", "earn_reversed", "redeemed", "redeem_restored"].includes(row.reason) &&
      /^(earn|redeem|restore):order_[A-Za-z0-9_-]+(?::[0-9]+)?$/.test(row.idempotency_key)) ||
      (row.reason === "friend_reversed" && row.metadata == null &&
        /^friend:[0-9a-f-]{36}:(sender|friend):reversed$/.test(row.idempotency_key))) &&
    ["delta_points", "delta_credit_cents", "delta_clawback_cents", "restore_shortfall_cents"].every((field) => !(field in row) || (typeof row[field] === "number" && Number.isSafeInteger(row[field]))) &&
    (row.clawback_mode == null || ["repay", "take_back", "restore"].includes(row.clawback_mode)) && isFinancialLedgerMetadata(row.metadata)
}

const EXTRA_ENTITIES: Record<string, string[]> = {
  customer: ["Customers", "CustomerGroups"],
  order: ["OrderAddresses", "OrderLineItems", "OrderLineItemTaxLines", "OrderLineItemAdjustments", "OrderShippingMethods", "OrderShippingMethodTaxLines", "OrderShippingMethodAdjustments", "ReturnItems", "OrderClaimItems", "OrderExchangeItems"],
  cart: ["Addresses", "LineItems", "LineItemTaxLines", "LineItemAdjustments", "ShippingMethods", "ShippingMethodTaxLines", "ShippingMethodAdjustments"],
  payment: ["AccountHolders", "Captures", "Refunds"],
  fulfillment: ["FulfillmentAddresses", "FulfillmentItems", "FulfillmentLabels"],
  auth: ["ProviderIdentities", "AuthVerifications"],
  notification: ["Notifications"],
  promotion: ["Promotions", "PromotionRules"],
  pricing: ["Prices", "PriceSets", "PriceLists"],
}
/** Every `update<Entity>` (and singular) service method the guard wraps, so a scan can pin each caller's call shape. */
export function guardedUpdateMethods(): string[] {
  const names = new Set<string>()
  for (const module of new Set([...SOURCES.map((s) => s.module), ...Object.keys(EXTRA_ENTITIES)])) {
    for (const entity of new Set([...SOURCES.filter((s) => s.module === module).map((s) => s.entity), ...(EXTRA_ENTITIES[module] ?? [])])) {
      names.add(`update${entity}`)
      names.add(`update${entity.replace(/s$/, "")}`)
    }
  }
  return [...names].sort()
}

const MUTATION_CALLBACKS: Record<string, string[]> = {
  delivery: ["mutate"],
  auth: ["startAuthMfa", "verifyAuthMfa", "createAuthMfaChallenge", "verifyAuthMfaChallenge", "disableAuthMfa", "generateAuthMfaRecoveryCodes", "useAuthMfaRecoveryCode", "requestAuthVerification", "confirmAuthVerification", "createPasswordResetToken", "consumePasswordResetToken"],
  customer: ["addCustomerToGroup"],
  pricing: ["addPrices", "addPriceListPrices", "updatePriceListPrices", "setPriceListRules"],
  order: ["registerOrderChange", "addOrderAction", "confirmOrderChange", "declineOrderChange", "cancelOrderChange", "applyPendingOrderActions", "revertLastVersion", "undoLastChange", "createClaim", "createExchange", "receiveReturn", "cancelReturn", "cancelClaim", "cancelExchange", "registerFulfillment", "cancelFulfillment", "registerShipment", "registerDelivery"],
  fulfillment: ["createReturnFulfillment"],
  promotion: ["registerUsage", "revertUsage", "addPromotionTargetRules", "addPromotionBuyRules"],
}

// Guard module service entry points, so HTTP, jobs and subscribers share the same boundary. Keeping this at
// the service boundary also covers core admin routes and future callers, rather than a list of URL patterns.
export function installErasureWriteGuards(scope: Scope, modules = [...new Set([...SOURCES.map((s) => s.module), ...Object.keys(EXTRA_ENTITIES)])]) {
  // Module links write through the framework Link service, not an entity module service. A
  // retained opaque customer id must not become a new profile/account link after erasure.
  let link: any
  try { link = scope.resolve("link") } catch { /* Scopes without module links have no link writer. */ }
  for (const method of ["create", "update"]) {
    const original = link?.[method]
    if (typeof original !== "function" || original[guarded]) continue
    const wrapped = async function(this: any, ...args: any[]) {
      if (erasureContext.getStore()?.active) return original.apply(this, args)
      return withDataWriteLock(scope, async () => {
        await assertIngestionAllowed(scope, args[0])
        return original.apply(this, args)
      })
    }
    Object.assign(wrapped, { [guarded]: true })
    link[method] = wrapped
  }
  for (const module of modules) {
    const service = scope.resolve(module)
    // These installed core callbacks write through internal services rather than generated methods.
    for (const method of MUTATION_CALLBACKS[module] ?? []) {
      const original = service[method]
      if (typeof original !== "function" || original[guarded]) continue
      const wrapped = async function(this: any, ...args: any[]) {
        if (erasureContext.getStore()?.active) return original.apply(this, args)
        return withDataWriteLock(scope, async () => {
          for (const argument of args) {
            const submitted = argument && typeof argument === "object" && !Array.isArray(argument) ? Object.fromEntries(Object.entries(argument).filter(([key]) => !CONTEXT_FIELDS.has(key))) : argument
            await assertIngestionAllowed(scope, submitted)
          }
          return original.apply(this, args)
        })
      }
      Object.assign(wrapped, { [guarded]: true })
      service[method] = wrapped
    }
    // Auth providers use callbacks backed by internal services, bypassing create/updateAuthIdentities.
    // Guard those callback writes too, including the persisted links of an id-only provider update.
    if (module === "auth" && typeof service.getAuthIdentityProviderService === "function" && !service.getAuthIdentityProviderService[guarded]) {
      const original = service.getAuthIdentityProviderService
      const wrapped = function(this: any, provider: string) {
        const callbacks = original.call(this, provider)
        const result = { ...callbacks }
        for (const method of ["create", "update"]) {
          if (typeof callbacks[method] !== "function") continue
          result[method] = async (...args: any[]) => {
            if (erasureContext.getStore()?.active) return callbacks[method](...args)
            return withDataWriteLock(scope, async () => {
              const entityId = method === "create" ? args[0]?.entity_id : args[0]
              await assertIngestionAllowed(scope, { provider, entity_id: entityId })
              if (method === "update" && typeof callbacks.retrieve === "function") await assertIngestionAllowed(scope, await callbacks.retrieve({ entity_id: entityId }))
              await assertIngestionAllowed(scope, { provider, ...(method === "create" ? args[0] : args[1]) })
              return callbacks[method](...args)
            })
          }
        }
        return result
      }
      Object.assign(wrapped, { [guarded]: true })
      service.getAuthIdentityProviderService = wrapped
    }
    if (module === "loyalty") {
      for (const method of ["getOrCreate", "adjust", "reserveHold", "releaseHold", "attachCreditLine", "consumeHold", "restoreRedemption"]) {
        const original = service[method]
        if (typeof original !== "function" || original[guarded]) continue
        const wrapped = async function(this: any, ...args: any[]) {
          if (erasureContext.getStore()?.active) return original.apply(this, args)
          const run = async () => {
            const input = typeof args[0] === "string" ? { [method === "getOrCreate" ? "customer_id" : "id"]: args[0] } : args[0]
            const moneyOnly = method === "adjust" ? financialAdjustment(input) : method === "restoreRedemption" && typeof args[0] === "string" && /^order_[A-Za-z0-9_-]+$/.test(args[0])
            if (!moneyOnly) await assertIngestionAllowed(scope, input)
            return original.apply(this, args)
          }
          return withDataWriteLock(scope, run)
        }
        Object.assign(wrapped, { [guarded]: true })
        service[method] = wrapped
      }
    }
    const entities = [...new Set([...SOURCES.filter((s) => s.module === module).map((s) => s.entity), ...(EXTRA_ENTITIES[module] ?? [])])]
    for (const entity of entities) {
      for (const verb of ["create", "update", "upsert", "restore", "add", "set"]) {
        for (const method of [`${verb}${entity}`, `${verb}${entity.replace(/s$/, "")}`]) {
          const original = service[method]
          if (typeof original !== "function" || original[guarded]) continue
          const wrapped = async function(this: any, ...args: any[]) {
            if (erasureContext.getStore()?.active) return original.apply(this, args)
            const run = async () => {
              const secondIsContext = args[1] && typeof args[1] === "object" && [...CONTEXT_FIELDS].some((key) => key in args[1])
              // A reserved context key must not conceal adjacent mutation fields in a selector update.
              const second = secondIsContext ? Object.fromEntries(Object.entries(args[1]).filter(([key]) => !CONTEXT_FIELDS.has(key))) : args[1]
              const patch = verb === "update" && (!secondIsContext || Object.keys(second).length) ? second : undefined
              const originals = Array.isArray(args[0]) ? args[0] : [args[0]]
              const updates = originals.map((row: any) => {
                const wrapped = verb === "update" && row && typeof row === "object" && "selector" in row && "data" in row
                const selector = wrapped ? row.selector : typeof row === "string" ? { id: row } : row
                const data = wrapped ? row.data : patch
                if (!selector || typeof selector !== "object" || Array.isArray(selector) || (wrapped && (!data || typeof data !== "object" || Array.isArray(data)))) {
                  throw new MedusaError(MedusaError.Types.INVALID_DATA, "We could not save your changes. Please refresh and try again.", "shopper_refusal")
                }
                return { selector, data, input: { ...selector, ...data } as Row }
              })
              // Core modules also accept (parentId, children, context). Guard every mutation argument,
              // not only the parent selector, while leaving transaction machinery out of traversal.
              for (const argument of args.slice(verb === "update" ? 2 : 1)) {
                if (!argument || typeof argument !== "object") continue
                const submitted = Array.isArray(argument) ? argument : Object.fromEntries(Object.entries(argument).filter(([key]) => !CONTEXT_FIELDS.has(key)))
                await assertIngestionAllowed(scope, submitted)
              }
              for (const { selector: target, data, input } of updates) {
                if (!input || typeof input !== "object") throw new MedusaError(MedusaError.Types.INVALID_DATA, "We could not save your changes. Please refresh and try again.", "shopper_refusal")
                const originalId = target.id
                if (data && "id" in data && data.id !== originalId) throw new MedusaError(MedusaError.Types.INVALID_DATA, "We could not find the record to update. Please refresh and try again.", "shopper_refusal")
                if (financialMutation(module, entity, verb, input)) continue
                // Updates may contain only id + free text. Re-read the old links before trusting the patch.
                if (["update", "upsert", "restore"].includes(verb) && (verb !== "upsert" || input.id) && typeof service[`list${entity}`] === "function") {
                  const selector = originalId ? { id: originalId } : data ? target : {}
                  if (!selector.id && !data) throw new MedusaError(MedusaError.Types.INVALID_DATA, "We could not find the record to update. Please refresh and try again.", "shopper_refusal")
                  const rows = await service[`list${entity}`](selector, { take: null, withDeleted: true })
                  for (const row of rows) await assertIngestionAllowed(scope, row)
                }
                await assertIngestionAllowed(scope, input)
              }
              return original.apply(this, args)
            }
            return withDataWriteLock(scope, run, module === "payment" && ASKS_THE_CARD_COMPANY.has(entity) ? paymentKey(args[0]) : undefined)
          }
          Object.assign(wrapped, { [guarded]: true })
          service[method] = wrapped
        }
      }
    }
  }
}
