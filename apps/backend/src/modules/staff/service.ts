import type { Context } from "@medusajs/framework/types"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import { InjectManager, InjectTransactionManager, MedusaContext, MedusaError, MedusaService } from "@medusajs/framework/utils"
import { LEGACY_ROLE, isStaffRole, roleChangeRefusal } from "../../lib/staff/roles"
import StaffApiKeyRole from "./models/staff-api-key-role"
import { assertStaffAuthorization, assertStaffSystemEffect } from "./authorization"
import StaffAuditEntry from "./models/staff-audit-entry"
import StaffFlag from "./models/staff-flag"
import StaffNote from "./models/staff-note"
import StaffRoleAssignment from "./models/staff-role-assignment"

const Base = MedusaService({
  StaffRoleAssignment,
  StaffApiKeyRole,
  StaffAuditEntry,
  StaffNote,
  StaffFlag,
})

const refuse = async (): Promise<never> => {
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "staff_audit_entry is append-only")
}

// The activity log is append-only. The database trigger is the real guard (it also stops raw SQL); replacing the
// generated update/delete/restore methods stops application code from even trying, and the unit test scans the
// source for stragglers.
export type CommittedRoleChange = { before: string | null; changed: boolean; entryId: string | null }
export type StaffActor = { id: string; type: "user" | "api-key" }
export type StaffAccessSnapshot = { live: boolean; deactivated: boolean; invite: "pending" | "completed" | null; role: string | null }
export type PendingRoleAlert = { id: string; actor_id: string | null; target_user_id: string; from_role: string | null; to_role: string }

class StaffModuleService extends Base {
  /** Resolve and mutate under the database mutex, then return the audit id from this very transaction. */
  @InjectManager()
  async setStaffRole(userId: string, role: string | null, actorId: string | null, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<CommittedRoleChange> {
    try {
      return await this.setStaffRole_(userId, role, actorId, context)
    } catch (error) {
      if ((error as Error).message?.includes("Keep at least one owner")) {
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Keep at least one owner: assign another active, bound owner first.")
      }
      throw error
    }
  }

  @InjectTransactionManager()
  protected async setStaffRole_(userId: string, role: string | null, actorId: string | null, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<CommittedRoleChange> {
    const manager = context.transactionManager as SqlEntityManager
    // Fence the lookups too. The table triggers independently fence all native module and compensation writes.
    await assertStaffAuthorization(manager)
    await manager.execute("update staff_owner_guard set generation = generation + 1 where id = true")
    const [user] = await manager.execute(`select u.id, u.metadata,
      exists(select 1 from auth_identity a where a.app_metadata->>'user_id' = u.id) as bound
      from "user" u where u.id = ? and u.deleted_at is null`, [userId])
    if (!user) throw new MedusaError(MedusaError.Types.NOT_FOUND, "That staff account does not exist")
    if (role === "owner" && (user.metadata?.status === "DEACTIVATED" || !user.bound)) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "An owner must have an active account that can sign in. Complete registration or reactivate it first.")
    }
    const [existing] = await this.listStaffRoleAssignments({ user_id: userId }, { take: 1 }, context)
    const before = existing?.role ?? null
    if (before === role) return { before, changed: false, entryId: null }
    // Transaction-local attribution also covers role deletion, which has no NEW.assigned_by.
    await manager.execute("select set_config('rapidfire.staff_actor', ?, true)", [actorId ?? ""])
    if (existing && role === null) await this.deleteStaffRoleAssignments(existing.id, context)
    else if (existing && role) await this.updateStaffRoleAssignments({ id: existing.id, role, assigned_by: actorId ?? "script" }, context)
    else if (role) await this.createStaffRoleAssignments({ user_id: userId, role, assigned_by: actorId ?? "script" }, context)
    // The generated create/update/delete only queue the change in the unit of work; the audit trigger (which sets
    // rapidfire.staff_role_entry) fires when the row is written. Write it now, inside this transaction, before reading.
    await manager.flush()
    const [entry] = await manager.execute("select current_setting('rapidfire.staff_role_entry', true) as id")
    if (!entry?.id) {
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE,
        "The staff role audit row was not written: the audit trigger on staff_role_assignment did not run. Check that the trigger staff_assignment_audit exists (`npx medusa db:migrate` reinstalls it) and report it.")
    }
    return { before, changed: true, entryId: entry.id }
  }

  /**
   * The role change a staff caller asked for (route, invite acceptance). The caller's authority is decided INSIDE the
   * role transaction, after the owner-guard row lock, on the caller's and the target's freshly read roles
   * (roleChangeRefusal): a manager only gives roles below manager, never to themselves, an owner or a manager.
   * A deleted, deactivated or unknown caller holds nothing. The assignment script stays on setStaffRole (CLI, trusted).
   */
  @InjectManager()
  async assignStaffRole(userId: string, role: string | null, actor: StaffActor, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<CommittedRoleChange> {
    if (role !== null && !isStaffRole(role)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Unknown staff role")
    try {
      return await this.assignStaffRole_(userId, role, actor, context)
    } catch (error) {
      if ((error as Error).message?.includes("Keep at least one owner")) {
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Keep at least one owner: assign another active, bound owner first.")
      }
      throw error
    }
  }

  @InjectTransactionManager()
  protected async assignStaffRole_(userId: string, role: string | null, actor: StaffActor, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<CommittedRoleChange> {
    const manager = context.transactionManager as SqlEntityManager
    // Serialize with every other role, owner and identity change before reading either role.
    await manager.execute("update staff_owner_guard set generation = generation + 1 where id = true")
    const actorRole = await this.liveActorRole(manager, actor)
    const [existing] = await this.listStaffRoleAssignments({ user_id: userId }, { take: 1 }, context)
    const refusal = roleChangeRefusal({ actorId: actor.id, actorRole, targetUserId: userId, from: existing?.role ?? null, to: role })
    if (refusal) throw new MedusaError(MedusaError.Types.FORBIDDEN, refusal)
    return this.setStaffRole_(userId, role, actor.id, context)
  }

  /** The caller's role as the gate would see it now: unassigned secret keys are full access, a gone account holds nothing. */
  private async liveActorRole(manager: Pick<SqlEntityManager, "execute">, actor: StaffActor): Promise<string | null> {
    const GONE = "revoked"
    if (actor.type === "api-key") {
      const [key] = await manager.execute(`select k.type, k.revoked_at,
        (select r.role from staff_api_key_role r where r.api_key_id = k.id and r.deleted_at is null limit 1) as role
        from api_key k where k.id = ? and k.deleted_at is null`, [actor.id])
      if (!key || key.type !== "secret" || key.revoked_at) return GONE
      return key.role ?? LEGACY_ROLE
    }
    const [user] = await manager.execute(`select u.metadata,
      (select r.role from staff_role_assignment r where r.user_id = u.id and r.deleted_at is null limit 1) as role,
      exists(select 1 from staff_pending_account p where p.user_id = u.id and p.completed_at is null) as invite_pending
      from "user" u where u.id = ? and u.deleted_at is null`, [actor.id])
    if (!user || user.metadata?.status === "DEACTIVATED" || user.invite_pending) return GONE
    return user.role ?? null
  }

  /** The caller's live role, for the invite routes (which also run under the staff account lock). */
  @InjectManager()
  async staffActorRole(actor: StaffActor, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<string | null> {
    return this.liveActorRole(context.manager as SqlEntityManager, actor)
  }

  // Pending acceptance of a role-bearing invite (table staff_pending_account, Migration20261204130000). Server-only:
  // no route writes it. A row with completed_at null makes the account unusable for every route (role-lookup.ts and
  // authorization.ts); completion commits together with the invite's role.

  /** Before the user row exists: the account is refused from its very first commit. */
  @InjectTransactionManager()
  async openPendingStaffAccount(userId: string, inviteId: string, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<void> {
    assertStaffSystemEffect()
    await (context.transactionManager as SqlEntityManager).execute(
      "insert into staff_pending_account (user_id, invite_id) values (?, ?)", [userId, inviteId])
  }

  /**
   * Everything a staff user's request is authorized from, read by ONE SQL statement (one database snapshot): whether
   * the account exists, its deactivation marker, its invite acceptance state and its role. No permission decision may
   * combine values from separate reads: a rollback commits "refused again" and "role withdrawn" separately, and a
   * request that saw the first state's acceptance but the second state's role would hold unassigned access.
   */
  @InjectManager()
  async staffAccessSnapshot(userId: string, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<StaffAccessSnapshot> {
    const [row] = await (context.manager as SqlEntityManager).execute(`select u.metadata,
      (select r.role from staff_role_assignment r where r.user_id = u.id and r.deleted_at is null limit 1) as role,
      (select case when p.completed_at is null then 'pending' else 'completed' end
        from staff_pending_account p where p.user_id = u.id limit 1) as invite
      from "user" u where u.id = ? and u.deleted_at is null`, [userId])
    if (!row) return { live: false, deactivated: false, invite: null, role: null }
    return { live: true, deactivated: row.metadata?.status === "DEACTIVATED", invite: row.invite ?? null, role: row.role ?? null }
  }

  /** `pending` refuses the account; `completed` is only a leftover row (reconciled away); null means never pending. */
  @InjectManager()
  async pendingStaffAccount(userId: string, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<"pending" | "completed" | null> {
    const [row] = await (context.manager as SqlEntityManager).execute(
      "select completed_at from staff_pending_account where user_id = ?", [userId])
    if (!row) return null
    return row.completed_at ? "completed" : "pending"
  }

  /**
   * The invite's role for the inviter (same authority check as assignStaffRole) AND the completion mark, in ONE
   * transaction: either the account has its role and is complete, or neither happened and it stays refused.
   */
  @InjectManager()
  async completeStaffInviteAcceptance(userId: string, role: string, inviter: StaffActor, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<CommittedRoleChange> {
    if (!isStaffRole(role)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Unknown staff role")
    try {
      return await this.completeStaffInviteAcceptance_(userId, role, inviter, context)
    } catch (error) {
      if ((error as Error).message?.includes("Keep at least one owner")) {
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Keep at least one owner: assign another active, bound owner first.")
      }
      throw error
    }
  }

  @InjectTransactionManager()
  protected async completeStaffInviteAcceptance_(userId: string, role: string, inviter: StaffActor, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<CommittedRoleChange> {
    assertStaffSystemEffect()
    const manager = context.transactionManager as SqlEntityManager
    const change = await this.assignStaffRole_(userId, role, inviter, context)
    const done = await manager.execute(
      "update staff_pending_account set completed_at = now() where user_id = ? and completed_at is null returning user_id", [userId])
    if (!done.length) {
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "The invite acceptance was not pending; nothing was given.")
    }
    return change
  }

  /** Rollback of a completed acceptance (events failed): refuse the account again first, in its own transaction. */
  @InjectTransactionManager()
  async reopenPendingStaffAccount(userId: string, inviteId: string, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<void> {
    assertStaffSystemEffect()
    await (context.transactionManager as SqlEntityManager).execute(
      `insert into staff_pending_account (user_id, invite_id) values (?, ?)
       on conflict (user_id) do update set completed_at = null`, [userId, inviteId])
  }

  /**
   * Removes a leftover row: a completed one, or a pending one whose user never existed or is gone. Never a live pending
   * account, so it is safe from any caller (role lookup runs it inside admitted requests).
   * A live pending account that still holds a role (a rollback reopened the row, then the process died before the role
   * was withdrawn) is deliberately KEPT REFUSED, role and all: withdrawing the role here would let a later completion
   * or a hand-deleted row turn it into a role-less account (wider access, see account-creation.ts reopenAcceptance).
   * It grants nothing while pending, and staff_live_owner_count() (Migration20261205090000) does not count it as an
   * owner, so it cannot keep the last usable owner from leaving. Staff remove the account (Admin > Staff) to clear it.
   */
  @InjectTransactionManager()
  async settlePendingStaffAccount(userId: string, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<void> {
    await (context.transactionManager as SqlEntityManager).execute(
      `delete from staff_pending_account p where p.user_id = ? and (p.completed_at is not null
        or not exists (select 1 from "user" u where u.id = p.user_id and u.deleted_at is null))`, [userId])
  }

  /** Key assignments require a live, bound owner, including calls from the CLI. Audit failure rolls back the role. */
  @InjectManager()
  async setApiKeyStaffRole(apiKeyId: string, role: string | null, actorId: string, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<CommittedRoleChange> {
    if (role !== null && !isStaffRole(role)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Unknown staff role")
    return this.setApiKeyStaffRole_(apiKeyId, role, actorId, context)
  }

  @InjectTransactionManager()
  protected async setApiKeyStaffRole_(apiKeyId: string, role: string | null, actorId: string, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<CommittedRoleChange> {
    const manager = context.transactionManager as SqlEntityManager
    // Serialize with owner demotion, deactivation and identity changes before checking authority.
    await manager.execute("update staff_owner_guard set generation = generation + 1 where id = true")
    const [actor] = await manager.execute(`select u.id, u.metadata, r.role,
      exists(select 1 from auth_identity a where a.app_metadata->>'user_id' = u.id) as bound
      from "user" u join staff_role_assignment r on r.user_id = u.id and r.deleted_at is null
      where u.id = ? and u.deleted_at is null`, [actorId])
    if (!actor || actor.role !== "owner" || !actor.bound || actor.metadata?.status === "DEACTIVATED") {
      throw new MedusaError(MedusaError.Types.FORBIDDEN, "Only an active owner can assign API key roles")
    }
    const [key] = await manager.execute("select id, type from api_key where id = ? and deleted_at is null", [apiKeyId])
    if (!key || key.type !== "secret") throw new MedusaError(MedusaError.Types.INVALID_DATA, "Choose an existing secret API key")
    const [existing] = await this.listStaffApiKeyRoles({ api_key_id: apiKeyId }, { take: 1 }, context)
    const before = existing?.role ?? null
    if (before === role) return { before, changed: false, entryId: null }
    if (existing && role === null) await this.deleteStaffApiKeyRoles(existing.id, context)
    else if (existing && role) await this.updateStaffApiKeyRoles({ id: existing.id, role, assigned_by: actorId }, context)
    else if (role) await this.createStaffApiKeyRoles({ api_key_id: apiKeyId, role, assigned_by: actorId }, context)
    const entry = await this.createStaffAuditEntries({
      actor_id: actorId, actor_role: "owner", action: "staff.role_changed", outcome: "ok", source: "explicit",
      target_type: "api-key", target_id: apiKeyId, summary: `API key role ${before ?? "none"} -> ${role ?? "none"}`,
      changes: { before: { role: before }, after: { role } },
    }, context)
    return { before, changed: true, entryId: entry.id }
  }

  @InjectManager()
  async pendingRoleAlerts(@MedusaContext() context: Context<SqlEntityManager> = {}): Promise<PendingRoleAlert[]> {
    return (context.manager as SqlEntityManager).execute("select * from staff_role_alert where delivered_at is null and retry_state = 'pending' order by created_at, id limit 100")
  }

  /** A PostgreSQL row lock owns delivery until commit or connection death, without an expiring lease. */
  @InjectManager()
  async deliverRoleAlert(id: string, send: (reconcile: boolean) => Promise<boolean | "uncertain">, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<void> {
    await this.deliverRoleAlert_(id, send, context)
  }

  @InjectTransactionManager()
  protected async deliverRoleAlert_(id: string, send: (reconcile: boolean) => Promise<boolean | "uncertain">, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<void> {
    const manager = context.transactionManager as SqlEntityManager
    const [alert] = await manager.execute("select id, delivered_at, retry_state from staff_role_alert where id = ? for update", [id])
    if (!alert || alert.delivered_at) return
    const result = await send(alert.retry_state === "reconcile")
    if (result === true) {
      await manager.execute("update staff_role_alert set delivered_at = now() where id = ? and delivered_at is null", [id])
    } else if (result === "uncertain" || alert.retry_state === "reconcile") {
      await manager.execute("update staff_role_alert set retry_state = 'reconcile', reconcile_after = now() + interval '1 hour' where id = ? and delivered_at is null", [id])
    }
  }

  @InjectManager()
  async reconcilingRoleAlerts(@MedusaContext() context: Context<SqlEntityManager> = {}): Promise<PendingRoleAlert[]> {
    return (context.manager as SqlEntityManager).execute("select * from staff_role_alert where delivered_at is null and retry_state = 'reconcile' and (reconcile_after is null or reconcile_after <= now()) order by reconcile_after nulls first, created_at, id limit 100")
  }

  @InjectManager()
  async roleAlertAttempt(key: string, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<{ state: string; provider_receipt: string | null } | undefined> {
    const [attempt] = await (context.manager as SqlEntityManager).execute("select state, provider_receipt from staff_role_alert_attempt where idempotency_key = ?", [key])
    return attempt ? { state: String(attempt.state), provider_receipt: typeof attempt.provider_receipt === "string" ? attempt.provider_receipt : null } : undefined
  }

  /** Commit before creating a notification. Only this ordering proves a later prepared row never dispatched. */
  @InjectManager()
  async prepareRoleAlertAttempt(key: string, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<void> {
    assertStaffSystemEffect()
    await (context.manager as SqlEntityManager).execute("insert into staff_role_alert_attempt (idempotency_key, state) values (?, 'prepared') on conflict (idempotency_key) do nothing", [key])
  }

  /** Independent commits survive a crash/rollback of the outbox owner or notification bookkeeping. */
  @InjectManager()
  async markRoleAlertAttempt(key: string, state: "dispatched" | "accepted", receipt: string | null = null, @MedusaContext() context: Context<SqlEntityManager> = {}): Promise<void> {
    assertStaffSystemEffect()
    await (context.manager as SqlEntityManager).execute(`insert into staff_role_alert_attempt (idempotency_key, state, provider_receipt, dispatched_at, accepted_at)
      values (?, ?, ?, now(), case when ? = 'accepted' then now() end)
      on conflict (idempotency_key) do update set state = excluded.state, provider_receipt = excluded.provider_receipt,
      dispatched_at = coalesce(staff_role_alert_attempt.dispatched_at, excluded.dispatched_at), accepted_at = excluded.accepted_at
      where staff_role_alert_attempt.state <> 'accepted'`, [key, state, receipt, state])
  }

  constructor(...args: ConstructorParameters<typeof Base>) {
    super(...args)
    Object.assign(this, {
      updateStaffAuditEntries: refuse,
      deleteStaffAuditEntries: refuse,
      softDeleteStaffAuditEntries: refuse,
      restoreStaffAuditEntries: refuse,
    })
  }
}

export default StaffModuleService
