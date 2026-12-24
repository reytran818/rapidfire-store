import { randomUUID } from "node:crypto"
import { acceptInviteWorkflow, createUserAccountWorkflow, createUsersWorkflow, createUsersWorkflowId, setAuthAppMetadataWorkflow } from "@medusajs/core-flows"
import type { AuthContext } from "@medusajs/framework/http"
import type { IEventBusModuleService, InviteWorkflow, MedusaContainer, UserDTO } from "@medusajs/framework/types"
import { MedusaWorkflow } from "@medusajs/framework/workflows-sdk"
import { ContainerRegistrationKeys, generateEntityId, MedusaError, Modules, TransactionState } from "@medusajs/framework/utils"
import {
  applyInviteRole, assertInviteRoleGrantable, InviteAcceptRefusal, inviteCarriesRole, inviteForToken,
  recordInviteAcceptRefusal, type InviteAcceptRefusalCode,
} from "./invites"
import { recordAudit } from "./audit"
import { forgetRole } from "./role-lookup"
import { staffService } from "./service"
import { runStaffUserWorkflow, staffAccountLockHeld, withStaffAccountLock } from "./owners"

export async function acceptStaffInvite(scope: MedusaContainer, input: InviteWorkflow.AcceptInviteWorkflowInputDTO): Promise<UserDTO[]> {
  return withStaffAccountLock(scope, async () => {
    // Read the invite first: acceptance deletes it. A failed read refuses; it never means "no role".
    const invite = await inviteForToken(scope, input.invite_token)
    if (!inviteCarriesRole(invite)) {
      // A core owner invite (no staff role): unchanged, the account starts with no role.
      return runStaffUserWorkflow(scope, acceptInviteWorkflow, input)
    }
    // The bound role is a required part of acceptance: refuse before creating anything when the inviter can no longer
    // give it. Otherwise the server picks the user id and records it as PENDING in the staff module's own table before
    // the user row exists (no client route can write that table), so the account is refused on every route from its
    // first commit. The role and the completion mark commit in ONE transaction; on any failure the account is refused
    // again first, then the workflow is cancelled (user removed, identity unbound, invite restored).
    let grant: Awaited<ReturnType<typeof assertInviteRoleGrantable>>
    try {
      grant = await assertInviteRoleGrantable(scope, invite)
    } catch (error) {
      await recordInviteAcceptRefusal(scope, invite, refusalCode(error))
      throw error
    }
    const userId = generateEntityId(undefined, "user")
    try {
      await staffService(scope).openPendingStaffAccount(userId, invite.id)
    } catch {
      await recordInviteAcceptRefusal(scope, invite, "settle_failed")
      throw new InviteAcceptRefusal("settle_failed")
    }
    const pendingInput = { ...input, user: { ...input.user, id: userId } } as InviteWorkflow.AcceptInviteWorkflowInputDTO
    let completed = false
    let refusal: InviteAcceptRefusal | undefined
    let settling = false
    let users: UserDTO[]
    try {
      users = await runStaffUserWorkflow(scope, acceptInviteWorkflow, pendingInput, async (created) => {
        settling = true
        // The id must be the one recorded as pending; anything else is refused and rolled back.
        if (created?.[0]?.id !== userId) {
          refusal = new InviteAcceptRefusal("settle_failed")
          throw refusal
        }
        try {
          await applyInviteRole(scope, grant.role, grant.inviter, userId, () => { completed = true })
        } catch (error) {
          refusal = error instanceof InviteAcceptRefusal ? error : new InviteAcceptRefusal("role_assignment_failed")
          throw refusal
        }
      }, async () => {
        // Completed (role given) but the events failed: refuse the account again BEFORE removing the role or the user.
        if (completed) await reopenAcceptance(scope, userId, invite.id)
      })
    } catch (error) {
      // Once the account existed, any failure (settle, event release, even a failed rollback) is this refusal; the
      // pending row keeps a leftover account unusable. A core token refusal before that keeps the gate's 401 row.
      await settleLeftover(scope, userId)
      if (!settling) throw error
      const final = refusal ?? new InviteAcceptRefusal("settle_failed")
      await recordInviteAcceptRefusal(scope, invite, final.code)
      throw final
    }
    // Completion is already committed with the role; removing the row is housekeeping (role-lookup.ts finishes it on
    // the next lookup if this fails), so a successful acceptance can never be locked out later.
    await settleLeftover(scope, userId)
    return users
  })
}

function refusalCode(error: unknown): InviteAcceptRefusalCode {
  return error instanceof InviteAcceptRefusal ? error.code : "settle_failed"
}

/**
 * The acceptance is being rolled back after it completed (event release failed): refuse again, then withdraw the role.
 * If the account cannot be refused again, the role is KEPT: withdrawing it would leave a completed account with no role,
 * which is wider access (admin.read, or everything under STAFF_UNASSIGNED_ACCESS=full) if deleting the user then fails.
 * The account then holds exactly its invited role. The workflow is still cancelled by the caller. Never throws.
 */
async function reopenAcceptance(scope: MedusaContainer, userId: string, inviteId: string): Promise<void> {
  let reason: "reopen_failed_role_kept" | "role_withdrawn" | "withdraw_failed" = "withdraw_failed"
  try {
    try {
      await staffService(scope).reopenPendingStaffAccount(userId, inviteId)
    } catch (error) {
      logWarn(scope, `[staff] invite rollback could not refuse ${userId} again, role kept code=${(error as MedusaError)?.type ?? "unknown"}`)
      reason = "reopen_failed_role_kept"
      return
    }
    try {
      // Acceptance runs with no admitted staff caller (as the grant above); the database still keeps one live owner.
      await staffService(scope).setStaffRole(userId, null, null)
      reason = "role_withdrawn"
    } catch (error) {
      logWarn(scope, `[staff] invite rollback could not remove the role of ${userId} code=${(error as MedusaError)?.type ?? "unknown"}`)
      reason = "withdraw_failed"
    }
  } finally {
    forgetRole(userId)
    await recordAudit(scope, {
      action: "staff.invite_rollback",
      outcome: reason === "role_withdrawn" ? "ok" : "failed",
      targetType: "user",
      targetId: userId,
      summary: `reason=${reason}`,
      changes: { reason: reason, invite_id: inviteId },
    })
  }
}

/** Removes the pending row only when it is completed or its user is gone; a live pending account stays refused. */
async function settleLeftover(scope: MedusaContainer, userId: string): Promise<void> {
  try {
    await staffService(scope).settlePendingStaffAccount(userId)
  } catch (error) {
    logWarn(scope, `[staff] invite pending row not settled on ${userId} code=${(error as MedusaError)?.type ?? "unknown"}`)
  }
}

function logWarn(scope: MedusaContainer, message: string): void {
  try {
    scope.resolve<{ warn(message: string): void }>(ContainerRegistrationKeys.LOGGER).warn(message)
  } catch { /* no logger */ }
}

const creationGuard = Symbol.for("rapidfire.staff.creation-guard")

/** The native CLI uses the registered engine entry, then binds its identity after run returns. */
export function guardDirectStaffCreation(): void {
  const registered = MedusaWorkflow.getWorkflow(createUsersWorkflowId) as Pick<ReturnType<typeof createUsersWorkflow>, "run" | "cancel">
  if (Reflect.get(registered.run, creationGuard)) {
    return
  }
  const nativeRun = registered.run
  const nativeCancel = registered.cancel
  const guardedRun = async (options: Parameters<typeof nativeRun>[0]) => {
    const scope = options?.container
    if (!scope || Array.isArray(scope)) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Direct staff creation requires an application container")
    }
    if (staffAccountLockHeld(scope) && options?.context?.preventReleaseEvents && options.context.parentStepIdempotencyKey) {
      // The guarded parent owns event release and compensation for this nested creation.
      return nativeRun(options)
    }
    return withStaffAccountLock(scope, async () => {
      const events = scope.resolve<IEventBusModuleService>(Modules.EVENT_BUS)
      const context = { ...options?.context, eventGroupId: randomUUID(), preventReleaseEvents: true }
      let outcome: Awaited<ReturnType<typeof nativeRun>>
      try {
        outcome = await nativeRun({ ...options, container: scope, context })
      } catch (error) {
        await events.clearGroupedEvents(context.eventGroupId)
        throw error
      }
      if ([TransactionState.FAILED, TransactionState.REVERTED].includes(outcome.transaction.getState())) {
        await events.clearGroupedEvents(context.eventGroupId)
        return outcome
      }
      try {
        await events.releaseGroupedEvents(context.eventGroupId)
      } catch (error) {
        try {
          await nativeCancel({ container: scope, transaction: outcome.transaction, context })
        } finally {
          await events.clearGroupedEvents(context.eventGroupId)
        }
        throw error
      }
      return outcome
    })
  }
  Reflect.set(guardedRun, creationGuard, true)
  registered.run = guardedRun as typeof nativeRun
}

/** Preserve the core provider checks and linking behavior, and settle creation before releasing the owner lock. */
export async function createStaffAccountFromIdentity(scope: MedusaContainer, auth: AuthContext, provider: string): Promise<UserDTO> {
  return withStaffAccountLock(scope, async () => {
    if (auth.actor_id) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "The user is already registered and cannot create a new account.")
    }
    const email = auth.user_metadata?.email as string | undefined
    if (!email) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Email is required to create a user account.")
    }
    const query = scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data: identities } = await query.graph({
      entity: "auth_identity",
      fields: ["id", "provider_identities.provider"],
      filters: { id: auth.auth_identity_id },
    })
    const providers = identities[0]?.provider_identities
    if (providers?.length !== 1 || providers[0]?.provider !== provider) {
      throw new MedusaError(MedusaError.Types.UNAUTHORIZED, `Only ${provider} identities can create a user account for this authentication context`)
    }
    const { data: users } = await query.graph({ entity: "user", fields: ["id"], filters: { email } })
    if (users[0]) {
      await runStaffUserWorkflow(scope, setAuthAppMetadataWorkflow, {
        authIdentityId: auth.auth_identity_id, actorType: "user", value: users[0].id,
      })
      const { data: linked } = await query.graph({ entity: "user", fields: ["*"], filters: { id: users[0].id } })
      return linked[0] as UserDTO
    }
    return runStaffUserWorkflow(scope, createUserAccountWorkflow, {
      authIdentityId: auth.auth_identity_id,
      userData: {
        email,
        first_name: auth.user_metadata?.given_name as string | undefined,
        last_name: auth.user_metadata?.family_name as string | undefined,
      },
    })
  })
}
