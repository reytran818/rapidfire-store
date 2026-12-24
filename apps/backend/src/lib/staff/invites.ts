import { createInvitesWorkflow, deleteInvitesWorkflow, refreshInviteTokensWorkflow } from "@medusajs/core-flows"
import type { InviteDTO, IUserModuleService, MedusaContainer } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import type { StaffActor } from "../../modules/staff/service"
import { withStaffAccountLock } from "./owners"
import { recordAudit } from "./audit"
import { reportCommittedRoleChange } from "./role-change"
import { inviteChangeRefusal, isStaffRole, type StaffRole } from "./roles"
import { staffService } from "./service"

// Staff invites that carry the role the new person gets (owner decision 2026-12-04, managers create staff).
// The role lives in the invite's metadata (staff_role, invited_by, invited_by_type); only these routes and the core
// invite routes (owner only, settings.edit) can write it. On acceptance the role is applied for the inviter, through the
// same authority check as a role change, so an inviter who has since lost that authority gives nothing.

export type StaffInviteView = {
  id: string
  email: string
  role: StaffRole | null
  accepted: boolean
  expires_at: string | null
  created_at: string | null
  /** Whether this caller may resend or revoke it. */
  can_change: boolean
}

type InviteMeta = { staff_role?: unknown; invited_by?: unknown; invited_by_type?: unknown }

export function inviteRoleOf(invite: Pick<InviteDTO, "metadata"> | null | undefined): StaffRole | null {
  const role = (invite?.metadata as InviteMeta | null | undefined)?.staff_role
  return isStaffRole(role) ? role : null
}

export function inviterOf(invite: Pick<InviteDTO, "metadata"> | null | undefined): StaffActor | null {
  const meta = invite?.metadata as InviteMeta | null | undefined
  if (typeof meta?.invited_by !== "string" || !meta.invited_by) return null
  return { id: meta.invited_by, type: meta.invited_by_type === "api-key" ? "api-key" : "user" }
}

const iso = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : typeof value === "string" ? value : null)

export function inviteView(invite: InviteDTO, actorRole: string | null): StaffInviteView {
  const role = inviteRoleOf(invite)
  return {
    id: invite.id,
    email: invite.email,
    role,
    accepted: !!invite.accepted,
    expires_at: iso(invite.expires_at),
    created_at: iso((invite as { created_at?: unknown }).created_at),
    can_change: inviteChangeRefusal(actorRole, role) === null,
  }
}

function refuse(reason: string | null): void {
  if (reason) throw new MedusaError(MedusaError.Types.FORBIDDEN, reason)
}

const users = (scope: MedusaContainer) => scope.resolve<IUserModuleService>(Modules.USER)

async function loadInvite(scope: MedusaContainer, id: string): Promise<InviteDTO> {
  const [invite] = await users(scope).listInvites({ id }, { take: 1 })
  if (!invite) throw new MedusaError(MedusaError.Types.NOT_FOUND, "That invite does not exist")
  return invite
}

export async function listStaffInvites(scope: MedusaContainer, actor: StaffActor): Promise<StaffInviteView[]> {
  const actorRole = await staffService(scope).staffActorRole(actor)
  // Accepted invites are deleted by the accept workflow; filter the flag anyway.
  const invites = await users(scope).listInvites({}, { take: 200, order: { created_at: "DESC" } })
  return invites.filter((invite) => !invite.accepted).map((invite) => inviteView(invite, actorRole))
}

/** Creates the invite under the staff account lock on the caller's live role. Returns the token for the accept link. */
export async function sendStaffInvite(scope: MedusaContainer, actor: StaffActor, email: string, role: StaffRole): Promise<{ invite: StaffInviteView; token: string }> {
  return withStaffAccountLock(scope, async () => {
    const actorRole = await staffService(scope).staffActorRole(actor)
    refuse(inviteChangeRefusal(actorRole, role))
    const { result } = await createInvitesWorkflow(scope).run({
      input: { invites: [{ email, metadata: { staff_role: role, invited_by: actor.id, invited_by_type: actor.type } }] },
    })
    const invite = result[0]
    return { invite: inviteView(invite, actorRole), token: invite.token }
  })
}

export async function resendStaffInvite(scope: MedusaContainer, actor: StaffActor, id: string): Promise<{ invite: StaffInviteView; token: string }> {
  return withStaffAccountLock(scope, async () => {
    const actorRole = await staffService(scope).staffActorRole(actor)
    const invite = await loadInvite(scope, id)
    refuse(inviteChangeRefusal(actorRole, inviteRoleOf(invite)))
    const { result } = await refreshInviteTokensWorkflow(scope).run({ input: { invite_ids: [id] } })
    return { invite: inviteView(result[0], actorRole), token: result[0].token }
  })
}

export async function revokeStaffInvite(scope: MedusaContainer, actor: StaffActor, id: string): Promise<StaffInviteView> {
  return withStaffAccountLock(scope, async () => {
    const actorRole = await staffService(scope).staffActorRole(actor)
    const invite = await loadInvite(scope, id)
    refuse(inviteChangeRefusal(actorRole, inviteRoleOf(invite)))
    await deleteInvitesWorkflow(scope).run({ input: { ids: [id] } })
    return inviteView(invite, actorRole)
  })
}

// Acceptance state of an account created from a role-bearing invite lives in the staff module's own table
// (staff_pending_account, server-only), never in user metadata, which the account can edit itself. While pending, the
// gate and transaction authorization refuse the account on every route, even if a rollback fails.

/** Fixed reason codes recorded when a role-bearing invite is refused at acceptance (audit summary, never an email). */
export type InviteAcceptRefusalCode =
  | "invite_lookup_failed" | "invite_role_invalid" | "inviter_not_allowed" | "role_assignment_failed" | "settle_failed"

const REFUSAL_MESSAGE: Record<InviteAcceptRefusalCode, string> = {
  invite_lookup_failed: "This invite could not be checked. Try again in a minute.",
  invite_role_invalid: "This invite is not valid any more. Ask for a new invite.",
  inviter_not_allowed: "The person who sent this invite can no longer give this role. Ask for a new invite.",
  role_assignment_failed: "The role in this invite could not be given. Nothing was created; try again or ask for a new invite.",
  settle_failed: "This invite could not be completed. Nothing was created; try again.",
}

export class InviteAcceptRefusal extends MedusaError {
  constructor(readonly code: InviteAcceptRefusalCode) {
    super(MedusaError.Types.FORBIDDEN, REFUSAL_MESSAGE[code])
  }
}

/** Whether the invite was made through the staff invite routes (it names a role), valid or not. */
export function inviteCarriesRole(invite: Pick<InviteDTO, "metadata"> | null | undefined): boolean {
  const meta = invite?.metadata as InviteMeta | null | undefined
  return !!meta && (meta.staff_role !== undefined || meta.invited_by !== undefined)
}

/**
 * Read before acceptance (the workflow deletes the invite). A missing token is left to the core workflow, which refuses
 * it; a failed lookup REFUSES (never "no role"), because a role-bearing invite read as null would create a role-less,
 * readable account.
 */
export async function inviteForToken(scope: MedusaContainer, token: string | undefined): Promise<InviteDTO> {
  if (!token) throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Invite token is required")
  let invite: InviteDTO | null | undefined
  try {
    invite = await users(scope).validateInviteToken(token)
  } catch (error) {
    // An expired or unknown token is the core refusal; anything else is an unreadable invite.
    const type = (error as MedusaError)?.type
    if (type === MedusaError.Types.INVALID_DATA || type === MedusaError.Types.UNAUTHORIZED || type === MedusaError.Types.NOT_FOUND) throw error
    throw new InviteAcceptRefusal("invite_lookup_failed")
  }
  if (!invite) throw new InviteAcceptRefusal("invite_lookup_failed")
  return invite
}

/** Friendly early refusal before anything is created. The authoritative check is assignStaffRole's, in its transaction. */
export async function assertInviteRoleGrantable(scope: MedusaContainer, invite: InviteDTO): Promise<{ role: StaffRole; inviter: StaffActor }> {
  const role = inviteRoleOf(invite)
  const inviter = inviterOf(invite)
  if (!role || !inviter) throw new InviteAcceptRefusal("invite_role_invalid")
  let actorRole: string | null
  try {
    actorRole = await staffService(scope).staffActorRole(inviter)
  } catch {
    throw new InviteAcceptRefusal("invite_lookup_failed")
  }
  if (inviteChangeRefusal(actorRole, role)) throw new InviteAcceptRefusal("inviter_not_allowed")
  return { role, inviter }
}

/**
 * Inside acceptance, before events are released (caller holds the staff account lock): give the new account the invite's
 * role for the inviter. The service decides on the inviter's live role inside the role transaction. Any failure THROWS
 * so the caller rolls the whole acceptance back; it never leaves an account without its role.
 */
export async function applyInviteRole(scope: MedusaContainer, role: StaffRole, inviter: StaffActor, userId: string | undefined, onAssigned: (userId: string) => void): Promise<void> {
  if (!userId) throw new InviteAcceptRefusal("role_assignment_failed")
  let change: Awaited<ReturnType<ReturnType<typeof staffService>["assignStaffRole"]>>
  try {
    // Acceptance runs with no admitted staff caller (the invitee has no account yet); the service checks the inviter
    // and marks the acceptance complete in the SAME transaction as the role.
    change = await staffService(scope).completeStaffInviteAcceptance(userId, role, inviter)
  } catch (error) {
    throw new InviteAcceptRefusal((error as MedusaError)?.type === MedusaError.Types.FORBIDDEN ? "inviter_not_allowed" : "role_assignment_failed")
  }
  // From here the role row exists and the account is complete: a later failure must refuse it again and withdraw it.
  onAssigned(userId)
  await reportCommittedRoleChange(scope, userId, role, inviter.id, change)
}

/** Audit row for a refused acceptance: ids and a fixed code only (no email, no message text). */
export async function recordInviteAcceptRefusal(scope: MedusaContainer, invite: Pick<InviteDTO, "id" | "metadata"> | null, code: InviteAcceptRefusalCode): Promise<void> {
  const inviter = inviterOf(invite)
  const role = inviteRoleOf(invite)
  await recordAudit(scope, {
    actorId: inviter?.id ?? null,
    action: "staff.invite_accept_refused",
    outcome: "denied",
    targetType: "invite",
    targetId: invite?.id ?? null,
    summary: `reason=${code}`,
    changes: { reason: code, role },
  })
}
