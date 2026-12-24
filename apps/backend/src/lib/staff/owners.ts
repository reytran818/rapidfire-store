import { randomUUID } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { removeUserAccountWorkflow, updateUsersWorkflow } from "@medusajs/core-flows"
import type { IAuthModuleService, IEventBusModuleService, ILockingModule, IUserModuleService, MedusaContainer, UpdateUserDTO } from "@medusajs/framework/types"
import type { ReturnWorkflow } from "@medusajs/framework/workflows-sdk"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { forgetRole, roleOf } from "./role-lookup"
import { protectReservedMetadata } from "./user-metadata"
import { staffService, type Scope } from "./service"

/**
 * How many owners other than `exceptUserId` still have an active admin account. Deleted or deactivated accounts do
 * not count. An unbound account (including a CLI user still being created) cannot replace an owner either.
 */
export async function otherLiveOwners(scope: Scope, exceptUserId: string): Promise<number> {
  const owners = (await staffService(scope).listStaffRoleAssignments({ role: "owner" }, { take: 200 })).filter((o) => o.user_id !== exceptUserId)
  if (!owners.length) {
    return 0
  }
  const users = (await (scope.resolve(Modules.USER) as { listUsers: (f: Record<string, unknown>, c?: Record<string, unknown>) => Promise<Array<{ id: string; metadata?: Record<string, unknown> | null }>> }).listUsers(
    { id: owners.map((o) => o.user_id) },
    { select: ["id", "metadata"], take: owners.length }
  ))
  const bound = await Promise.all(users.filter((user) => user.metadata?.status !== "DEACTIVATED").map((user) => hasUserIdentity(scope, user.id)))
  return bound.filter(Boolean).length
}

export const ROLE_LOCK_KEY = "staff-role-assignment"

// Only tracks the current awaited chain. PostgreSQL is authoritative for owner preservation; Redis orders workflows.
const heldAccountLock = new AsyncLocalStorage<{ scope: MedusaContainer; registration: unknown; active: boolean; signal?: AbortSignal }>()

export function staffAccountLockHeld(scope: MedusaContainer): boolean {
  const held = heldAccountLock.getStore()
  return held?.active === true && !held.signal?.aborted && (held.scope === scope || (!!held.registration && held.registration === scope.registrations?.[Modules.LOCKING]))
}

async function hasUserIdentity(scope: Scope, userId: string): Promise<boolean> {
  const identities = await scope.resolve<IAuthModuleService>(Modules.AUTH).listAuthIdentities(
    { app_metadata: { user_id: userId } },
    { select: ["id"], take: 1 }
  )
  return identities.length > 0
}

/** Call inside ROLE_LOCK_KEY, after waiting, never from a stale pre-lock user lookup. */
export async function assertStaffRoleTarget(scope: Scope, userId: string, role: string | null): Promise<void> {
  const [user] = await scope.resolve<IUserModuleService>(Modules.USER).listUsers(
    { id: userId }, { select: ["id", "metadata"], take: 1 }
  )
  if (!user) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "That staff account does not exist")
  }
  if (role === "owner" && (user.metadata?.status === "DEACTIVATED" || !(await hasUserIdentity(scope, userId)))) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "An owner must have an active account that can sign in. Complete registration or reactivate it first.")
  }
}

/** Hold through the awaited core handler, including every creation step and its compensation. */
export async function withStaffAccountLock<T>(scope: MedusaContainer, action: () => Promise<T>): Promise<T> {
  if (staffAccountLockHeld(scope)) {
    return action()
  }
  return scope.resolve<ILockingModule>(Modules.LOCKING).execute(ROLE_LOCK_KEY, async (signal?: AbortSignal) => {
    signal?.throwIfAborted()
    // Medusa copies containers for nested workflows, preserving their module registrations.
    const held = { scope, registration: scope.registrations?.[Modules.LOCKING], active: true, signal }
    return heldAccountLock.run(held, async () => {
      try {
        return await action()
      } finally {
        held.active = false
      }
    })
  }, { timeout: 10 })
}

/** Called under ROLE_LOCK_KEY. Core onFinish callbacks are not awaited by run() and can cancel later. */
/**
 * Runs a core user workflow with its events held. `settle` (optional) runs after the workflow committed and before its
 * events are released; if it or the release throws, `unsettle` undoes whatever settle completed (while the workflow's
 * rows still exist), then the workflow is cancelled (its own compensation undoes every step) and the grouped events are
 * dropped, so nothing it created survives a failed settle.
 */
export async function runStaffUserWorkflow<TInput, TOutput>(scope: MedusaContainer, workflow: ReturnWorkflow<TInput, TOutput, []>, input: TInput, settle?: (result: TOutput) => Promise<void>, unsettle?: () => Promise<void>): Promise<TOutput> {
  const runner = workflow(scope)
  const events = scope.resolve<IEventBusModuleService>(Modules.EVENT_BUS)
  const context = { eventGroupId: randomUUID(), preventReleaseEvents: true }
  let outcome: Awaited<ReturnType<typeof runner.run>>
  try {
    outcome = await runner.run({ input, context })
  } catch (error) {
    await events.clearGroupedEvents(context.eventGroupId)
    throw error
  }
  try {
    if (settle) await settle(outcome.result)
    await events.releaseGroupedEvents(context.eventGroupId)
  } catch (error) {
    try {
      if (unsettle) await unsettle()
      await runner.cancel({ transaction: outcome.transaction, context })
    } finally {
      await events.clearGroupedEvents(context.eventGroupId)
    }
    throw error
  }
  return outcome.result
}

/**
 * All core user updates share the owner lock, including metadata and future status fields. `caller` is the signed-in
 * user making the request: a self-edit is re-checked AFTER the lock wait, so a request admitted before its account was
 * refused (for example queued behind an invite acceptance that then failed) changes nothing. Reserved `staff_` metadata keys are
 * protected against both merge and replacement (user-metadata.ts), on the account's metadata read under the lock.
 */
export async function updateStaffUser(scope: MedusaContainer, userId: string, updates: Omit<UpdateUserDTO, "id">, caller?: { id?: string; type?: string }): Promise<void> {
  await withStaffAccountLock(scope, async () => {
    // A self-edit needs no permission, so its only check is that the account itself is still usable: re-read it
    // after the wait (transaction authorization repeats this at the write). Other edits are re-checked at the write.
    if (caller?.id && caller.id === userId && caller.type !== "api-key") await roleOf(scope, caller.id, true)
    const write = { ...updates }
    if (updates.metadata !== undefined) {
      const [current] = await scope.resolve<IUserModuleService>(Modules.USER).listUsers({ id: userId }, { select: ["id", "metadata"], take: 1 })
      write.metadata = protectReservedMetadata(updates.metadata as Record<string, unknown> | null, current?.metadata) as UpdateUserDTO["metadata"]
    }
    const [assignment] = await staffService(scope).listStaffRoleAssignments({ user_id: userId }, { take: 1 })
    if (assignment?.role === "owner" && write.metadata?.status === "DEACTIVATED" && (await otherLiveOwners(scope, userId)) === 0) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Keep at least one owner: assign another owner first.")
    }
    await runStaffUserWorkflow(scope, updateUsersWorkflow, { updates: [{ ...write, id: userId }] })
    forgetRole(userId)
  })
}

/** The owner check and Medusa's complete user-removal workflow share the role-change lock. */
export async function removeStaffUser(scope: MedusaContainer, userId: string, actorId: string): Promise<void> {
  if (actorId === userId) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "A user cannot delete itself")
  }
  await withStaffAccountLock(scope, async () => {
    const [assignment] = await staffService(scope).listStaffRoleAssignments({ user_id: userId }, { take: 1 })
    if (assignment?.role === "owner" && (await otherLiveOwners(scope, userId)) === 0) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Keep at least one owner: assign another owner first.")
    }
    await runStaffUserWorkflow(scope, removeUserAccountWorkflow, { userId })
    forgetRole(userId)
  })
}
