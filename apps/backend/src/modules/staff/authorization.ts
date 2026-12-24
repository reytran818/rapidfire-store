import { dirname, join } from "node:path"
import { AsyncLocalStorage } from "node:async_hooks"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import { WorkflowManager, type WorkflowDefinition } from "@medusajs/framework/orchestration"
import PaymentModuleService from "@medusajs/payment/dist/services/payment-module"
import { MedusaError, MikroOrmBase } from "@medusajs/framework/utils"
import type { Scope } from "../../lib/staff/service"
import { isAllowListRole } from "../../lib/staff/integration"
import { LEGACY_ROLE, roleCan, type Permission } from "../../lib/staff/roles"

export type StaffAuthorization = { actorId: string; actorType?: "user" | "api-key"; permissions: Permission[] }
const stateKey = Symbol.for("rapidfire.staff.authorization-state")
type PaymentEffect = { consequences: boolean; repository: object }
type AuthorizationState = { authorization: AsyncLocalStorage<StaffAuthorization | undefined>; paymentEffect: AsyncLocalStorage<PaymentEffect> }
const state: AuthorizationState = Reflect.get(globalThis, stateKey) ?? {
  authorization: new AsyncLocalStorage<StaffAuthorization | undefined>(),
  paymentEffect: new AsyncLocalStorage<PaymentEffect>(),
}
Reflect.set(globalThis, stateKey, state)
// Native repositories and their installed wrappers can outlive a reloaded application module.
state.paymentEffect ??= new AsyncLocalStorage<PaymentEffect>()
const { authorization, paymentEffect } = state
const guarded = Symbol.for("rapidfire.staff.transaction-authorization-all-modules-v3")

/** Carries identity and required permissions, never an admission-time role, through awaited handlers. */
export function withStaffAuthorization<T>(caller: StaffAuthorization | undefined, action: () => T): T {
  return authorization.run(caller, action)
}

/**
 * Adds one more required permission for the rest of the awaited action. Every guarded transaction inside it then
 * re-checks that permission against the live role, in the same statement and under the same mutex as the gate's own
 * permissions, so a demotion that commits after a handler's extra check still stops the write. Only ever stricter: with
 * no admitted caller (scripts, jobs) it changes nothing.
 */
export function withExtraStaffPermission<T>(permission: Permission, action: () => T): T {
  const caller = authorization.getStore()
  if (!caller || caller.permissions.includes(permission)) return action()
  return authorization.run({ ...caller, permissions: [...caller.permissions, permission] }, action)
}

/** Audit, delivery and engine-owned rollback are consequences of a committed/attempted change. */
export function withStaffSystemEffect<T>(action: () => T): T {
  return authorization.run(undefined, action)
}

/** Journal evidence is written only by trusted dispatch/recovery, never by an admitted route caller. */
export function assertStaffSystemEffect(): void {
  if (authorization.getStore()) throw new MedusaError(MedusaError.Types.FORBIDDEN, "Internal staff effect requires system ownership")
}

/** This mutex cannot expire and covers the live observation through the actual database write/commit. */
export async function assertStaffAuthorization(manager: Pick<SqlEntityManager, "execute">): Promise<void> {
  const caller = authorization.getStore()
  if (!caller) return
  await manager.execute("update staff_owner_guard set generation = generation + 1 where id = true")
  if (caller.actorType === "api-key") {
    const [key] = await manager.execute(`select k.type, k.revoked_at,
      (select r.role from staff_api_key_role r where r.api_key_id = k.id and r.deleted_at is null limit 1) as role
      from api_key k where k.id = ? and k.deleted_at is null`, [caller.actorId])
    if (!key || key.type !== "secret" || key.revoked_at) {
      throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Staff access was revoked. Use an active secret API key.")
    }
    if (isAllowListRole(key.role) || caller.permissions.some((permission) => !roleCan(key.role ?? LEGACY_ROLE, permission))) {
      throw new MedusaError(MedusaError.Types.FORBIDDEN, "Staff access changed. Ask an owner for permission.")
    }
    return
  }
  const [user] = await manager.execute(`select u.metadata,
    (select r.role from staff_role_assignment r where r.user_id = u.id and r.deleted_at is null limit 1) as role,
    exists(select 1 from staff_pending_account p where p.user_id = u.id and p.completed_at is null) as invite_pending
    from "user" u where u.id = ? and u.deleted_at is null`, [caller.actorId])
  if (!user || user.metadata?.status === "DEACTIVATED") {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Staff access was revoked. Sign in with an active account.")
  }
  // An account whose invite acceptance has not completed (server-only table, never user metadata) holds nothing, on
  // every route including its own record: a request admitted earlier and queued behind a failed acceptance stops here.
  if (user.invite_pending) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "That staff account is not ready yet")
  }
  if (isAllowListRole(user.role) || caller.permissions.some((permission) => !roleCan(user.role, permission))) {
    throw new MedusaError(MedusaError.Types.FORBIDDEN, "Staff access changed. Ask an owner for permission.")
  }
}

/** Retained for callers from earlier module versions; authorization no longer depends on registration. */
export function protectStaffRepository(_repository: object): void {
  guardStaffTransactions()
}

/** Every Medusa module repository inherits this boundary, including money, stock, customers and links. */
export function guardStaffTransactions(_scope?: Scope): void {
  guardPaymentEffects()
  guardPluginRefunds()
  const prototype = MikroOrmBase.prototype
  if (!Reflect.get(prototype.transaction, guarded)) {
    const original = prototype.transaction
    const transaction: typeof original = function (task, options) {
      const caller = authorization.getStore()
      // Repositories can retain an older wrapper across reloads. Only the current assertion owns
      // admission; restore identity for the actual callback so nested callers remain guarded.
      return withStaffSystemEffect(() => original.call(this, (manager: unknown) =>
        withStaffAuthorization(caller, async () => {
          const effect = paymentEffect.getStore()
          if (!effect?.consequences || effect.repository !== this) await assertStaffAuthorization(manager as SqlEntityManager)
          return task(manager as never)
        }), options))
    }
    Reflect.set(transaction, guarded, true)
    prototype.transaction = transaction
  }
  // Only the registered engine callback may roll back an admitted operation after revocation.
  // HTTP workflow execution/step/cancel entrypoints remain blocked by route-policy.ts.
  for (const workflow of (WorkflowManager.getWorkflows() as Map<string, WorkflowDefinition>).values()) {
    for (const handler of workflow.handlers_.values()) {
      const compensate = handler?.compensate
      if (!compensate || Reflect.get(compensate, guarded)) continue
      const wrapped: typeof compensate = (args) => withStaffSystemEffect(() => compensate(args))
      Reflect.set(wrapped, guarded, true)
      handler.compensate = wrapped
    }
  }
}

/** The pinned service commits capture/refund rows before calling these separate provider methods. */
function guardPaymentEffects(): void {
  type PaymentBoundary = {
    baseRepository_: { transaction<T>(task: (manager: SqlEntityManager) => Promise<T>): Promise<T> }
  }
  const prototype = PaymentModuleService.prototype
  for (const name of ["capturePayment", "refundPayment"] as const) {
    const original = prototype[name]
    if (Reflect.get(original, guarded)) continue
    const wrapped = function (this: PaymentModuleService, ...args: Parameters<typeof original>) {
      // Consequence authority is local to this native invocation, never to the surrounding workflow.
      return paymentEffect.run({ consequences: false, repository: Reflect.get(this, "baseRepository_") }, () => original.apply(this, args))
    }
    Reflect.set(wrapped, guarded, true)
    Reflect.set(prototype, name, wrapped)
  }
  // Other native provider effects have no provisional capture/refund transaction. Own their
  // entire invocation, including session/account lookups, dispatch and database bookkeeping.
  for (const name of ["cancelPayment", "createPaymentSession", "updatePaymentSession", "deletePaymentSession", "authorizePaymentSession", "createAccountHolder", "updateAccountHolder", "deleteAccountHolder", "createPaymentMethods", "deletePaymentMethods"]) {
    const original = Reflect.get(prototype, name) as (...args: unknown[]) => Promise<unknown>
    if (Reflect.get(original, guarded)) continue
    const wrapped = function (this: PaymentBoundary, ...args: unknown[]) {
      if (!authorization.getStore()) return original.apply(this, args)
      return this.baseRepository_.transaction(async (manager) => {
        await assertStaffAuthorization(manager)
        return withStaffSystemEffect(() => original.apply(this, args))
      })
    }
    Reflect.set(wrapped, guarded, true)
    Reflect.set(prototype, name, wrapped)
  }
  for (const name of ["capturePaymentFromProvider_", "refundPaymentFromProvider_"]) {
    const original = Reflect.get(prototype, name) as (...args: unknown[]) => Promise<unknown>
    if (Reflect.get(original, guarded)) continue
    const wrapped = async function (this: PaymentBoundary, ...args: unknown[]) {
      if (!authorization.getStore()) return original.apply(this, args)
      const effect = paymentEffect.getStore()
      let completed = false
      let completedResult: unknown
      try {
        return await this.baseRepository_.transaction(async (manager) => {
          await assertStaffAuthorization(manager)
          // Keep the PostgreSQL owner mutex until dispatch and its immediate bookkeeping finish.
          // Nested native updates use their existing context, not a second mutex connection.
          const result = await withStaffSystemEffect(() => original.apply(this, args))
          completed = true
          completedResult = result
          if (effect) effect.consequences = true
          return result
        })
      } catch (error) {
        // This transaction changes only the ownership generation. If native dispatch AND its
        // bookkeeping already finished, a later ownership-commit error must not delete that effect.
        if (completed) return completedResult
        // The native method deletes its provisional capture/refund on failure. Revocation must
        // not prevent that cleanup. This marker ends when this native invocation returns.
        if (effect) effect.consequences = true
        throw error
      }
    }
    Reflect.set(wrapped, guarded, true)
    Reflect.set(prototype, name, wrapped)
  }
}

/** The installed plugin has a direct external refund path, followed by native mirror bookkeeping. */
function guardPluginRefunds(): void {
  const refunds = require(join(dirname(require.resolve("@octopay/medusa/package.json")), ".medusa/server/src/lib/refunds.js")) as {
    reconcileRefund: (...args: unknown[]) => Promise<unknown>
  }
  const original = refunds.reconcileRefund
  if (Reflect.get(original, guarded)) return
  const wrapped: typeof original = (...args) => {
    if (!authorization.getStore()) return original(...args)
    const container = args[3] as Scope
    const payment = container.resolve("payment") as unknown as {
      baseRepository_: { transaction<T>(task: (manager: SqlEntityManager) => Promise<T>): Promise<T> }
    }
    // Own the complete reconciler, including its bridge lock wait and durable provider/native receipts.
    return payment.baseRepository_.transaction(async (manager) => {
      await assertStaffAuthorization(manager)
      return withStaffSystemEffect(() => original(...args))
    })
  }
  Reflect.set(wrapped, guarded, true)
  refunds.reconcileRefund = wrapped
}
