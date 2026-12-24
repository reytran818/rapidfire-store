// Review staff-access-owner (high): the role an invite carries is a REQUIRED part of acceptance. If it cannot be given
// (inviter demoted or removed, lookup failure, assignment failure, event release failure) nothing usable is left: the
// account and identity binding are rolled back, the invite stands, the refusal is a 403 with a fixed reason code, and the
// activity log records ids and that code only. Medusa's acceptInviteWorkflow and its compensation run for real; only
// module storage is replaced. Every case runs under the default and the STAFF_UNASSIGNED_ACCESS=full configuration.
import { getHttpResponseFromError } from "@medusajs/framework/http"
import { createMedusaContainer, ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { createUsersWorkflowId } from "@medusajs/core-flows"
import { MedusaWorkflow } from "@medusajs/framework/workflows-sdk"
import { EventEmitter } from "node:events"
import { POST as acceptInvite } from "../../../api/admin/invites/accept/route"
import { POST as updateUser } from "../../../api/admin/users/[id]/route"
import { POST as changeRole } from "../../../api/admin/staff/roles/[userId]/route"
import { POST as sendInvite } from "../../../api/admin/staff/invites/route"
import { guardDirectStaffCreation } from "../account-creation"
import { staffGate } from "../gate"
import { forgetRole, roleOf } from "../role-lookup"
import { roleCan } from "../roles"
import { assignFixtureStaffRole, setFixtureStaffRole } from "./role-fixture"

type Lookup = "ok" | "null" | "throws" | "invalid-token"
type Options = {
  lookup?: Lookup
  inviteMeta?: Record<string, unknown> | null
  /** Runs while the user row is being created: a concurrent change after the early check. */
  onCreate?: (f: Fixture) => void
  assignment?: "real" | "throws"
  release?: "ok" | "fails"
  /** Runs when the events are about to be released (the acceptance completed, the role exists). */
  onRelease?: (f: Fixture) => Promise<void>
  deleteFails?: boolean
  /** How many times removing a pending row fails before it works. */
  settleFails?: number
  openFails?: boolean
  reopenFails?: boolean
  withdrawFails?: boolean
  /**
   * Review 4: pauses an admin request right after it observed the acceptance state (the place where the old lookup
   * read the pending row and then, separately, the role). Hooked into both the old pending-row read and the single
   * access snapshot, so the same test exercises whichever the lookup uses.
   */
  pauseAfterAcceptanceRead?: { reached: () => void; resume: Promise<void> }
}

const CATALOG_INVITE = { staff_role: "catalog", invited_by: "user_manager", invited_by_type: "user" }

function fixture(opts: Options = {}) {
  const live = new Set(["user_owner", "user_manager"])
  const userMeta = new Map<string, Record<string, unknown>>()
  const roles = new Map([["user_owner", "owner"], ["user_manager", "manager"]])
  const authMeta = new Map<string, Record<string, unknown>>([["auth_owner", { user_id: "user_owner" }], ["auth_pending", {}]])
  const invites = { deleted: false, restored: false }
  const audits: Array<Record<string, unknown>> = []
  const calls = { createUsers: 0, settle: 0, withdraw: 0 }
  // staff_pending_account: user id -> completed. Server-only: nothing in user metadata.
  const pending = new Map<string, { invite: string; completed: boolean }>()
  const created = { id: "" }
  // Armed by the test for one user id, right before it starts the request to pause.
  const pauseFor = { id: "" }
  const scope = createMedusaContainer()
  const f = { scope, live, userMeta, roles, authMeta, invites, audits, calls, pending, created, pauseFor }
  let queue = Promise.resolve()
  const meta = opts.inviteMeta === undefined ? CATALOG_INVITE : opts.inviteMeta
  const pauseOnce = async (userId: string) => {
    if (!opts.pauseAfterAcceptanceRead || pauseFor.id !== userId) return
    pauseFor.id = ""
    opts.pauseAfterAcceptanceRead.reached()
    await opts.pauseAfterAcceptanceRead.resume
  }
  scope.register({
    [Modules.LOCKING]: { resolve: () => ({ execute: (_key: string, action: () => Promise<unknown>) => {
      const result = queue.then(action)
      queue = result.then(() => undefined, () => undefined)
      return result
    } }) },
    [Modules.USER]: { resolve: () => ({
      validateInviteToken: async () => {
        if (opts.lookup === "throws") throw new Error("connection reset")
        if (opts.lookup === "invalid-token") throw new MedusaError(MedusaError.Types.INVALID_DATA, "The invite token is invalid")
        if (opts.lookup === "null") return null
        return { id: "invite_pending", email: "pending@example.com", metadata: meta }
      },
      createUsers: async (rows: Array<{ id?: string; metadata?: Record<string, unknown> }>) => {
        calls.createUsers++
        // As Medusa's DML id hook: a supplied id is kept, otherwise one is generated.
        const id = rows[0]?.id ?? "user_core_invite"
        created.id = id
        live.add(id)
        userMeta.set(id, { ...(rows[0]?.metadata ?? {}) })
        opts.onCreate?.(f)
        return [{ id, email: "pending@example.com" }]
      },
      listUsers: async (q: { id?: string | string[] }) => [...live]
        .filter((id) => !q.id || (Array.isArray(q.id) ? q.id.includes(id) : id === q.id))
        .map((id) => ({ id, email: `${id}@example.com`, metadata: userMeta.get(id) ?? {} })),
      updateUsers: async (input: { id: string; metadata?: Record<string, unknown> } | Array<{ id: string; metadata?: Record<string, unknown> }>) => {
        // Replacement semantics (the strictest case for reserved keys): the stored metadata is what was sent.
        const rows = Array.isArray(input) ? input : [input]
        for (const row of rows) if (row.metadata !== undefined) userMeta.set(row.id, { ...(row.metadata ?? {}) })
        return input
      },
      softDeleteInvites: async () => { invites.deleted = true },
      restoreInvites: async () => { invites.restored = true; invites.deleted = false },
      deleteUsers: async (ids: string[]) => {
        if (opts.deleteFails) throw new Error("delete failed")
        for (const id of ids) live.delete(id)
      },
      createInvites: async () => { throw new Error("must not create an invite") },
    }) },
    [Modules.AUTH]: { resolve: () => ({
      retrieveAuthIdentity: async (id: string) => ({ id, app_metadata: { ...authMeta.get(id) } }),
      updateAuthIdentities: async (row: { id: string; app_metadata: Record<string, unknown> }) => { authMeta.set(row.id, { ...row.app_metadata }) },
    }) },
    staff: { resolve: () => ({
      openPendingStaffAccount: async (userId: string, inviteId: string) => {
        if (opts.openFails) throw new Error("database unavailable")
        pending.set(userId, { invite: inviteId, completed: false })
      },
      pendingStaffAccount: async (userId: string) => {
        const row = pending.get(userId)
        const state = row ? (row.completed ? "completed" : "pending") : null
        await pauseOnce(userId)
        return state
      },
      // As the real service: ONE statement, so liveness, acceptance state and role are observed together.
      staffAccessSnapshot: async (userId: string) => {
        const row = pending.get(userId)
        const snapshot = {
          live: live.has(userId),
          deactivated: userMeta.get(userId)?.status === "DEACTIVATED",
          invite: row ? (row.completed ? "completed" : "pending") : null,
          role: roles.get(userId) ?? null,
        }
        await pauseOnce(userId)
        return snapshot
      },
      // As the real service: the role and the completion mark commit together or not at all.
      completeStaffInviteAcceptance: async (userId: string, role: string, actor: { id: string; type: "user" | "api-key" }) => {
        if (opts.assignment === "throws") throw new Error("database unavailable")
        if (actor.type === "user" && !live.has(actor.id)) throw new MedusaError(MedusaError.Types.FORBIDDEN, "Only an owner or manager can change staff roles.")
        const row = pending.get(userId)
        if (!row || row.completed) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "not pending")
        const change = await assignFixtureStaffRole(scope, userId, role, actor)
        row.completed = true
        return change
      },
      reopenPendingStaffAccount: async (userId: string, inviteId: string) => {
        if (opts.reopenFails) throw new Error("database unavailable")
        pending.set(userId, { invite: inviteId, completed: false })
      },
      settlePendingStaffAccount: async (userId: string) => {
        calls.settle++
        if ((opts.settleFails ?? 0) >= calls.settle) throw new Error("database unavailable")
        const row = pending.get(userId)
        if (row && (row.completed || !live.has(userId))) pending.delete(userId)
      },
      setStaffRole: async (userId: string, role: string | null, actorId: string | null) => {
        if (role === null) calls.withdraw++
        if (opts.withdrawFails && role === null) throw new Error("database unavailable")
        return setFixtureStaffRole(scope, userId, role, actorId)
      },
      assignStaffRole: (userId: string, role: string | null, actor: { id: string; type: "user" | "api-key" }) => {
        if (opts.assignment === "throws") throw new Error("database unavailable")
        // Production reads the inviter's live role inside the transaction: a removed user has none.
        if (actor.type === "user" && !live.has(actor.id)) throw new MedusaError(MedusaError.Types.FORBIDDEN, "Only an owner or manager can change staff roles.")
        return assignFixtureStaffRole(scope, userId, role, actor)
      },
      // As the real service: a removed or deactivated account holds nothing (not "no role", which full access widens).
      staffActorRole: async (actor: { id: string }) => (live.has(actor.id) ? roles.get(actor.id) ?? null : "revoked"),
      markRoleAlertDelivered: async () => undefined,
      listStaffApiKeyRoles: async () => [],
      listStaffRoleAssignments: async (q: { user_id?: string; role?: string }) => [...roles]
        .filter(([id, role]) => (!q.user_id || id === q.user_id) && (!q.role || role === q.role))
        .map(([user_id, role]) => ({ id: `assignment_${user_id}`, user_id, role })),
      createStaffRoleAssignments: async (row: { user_id: string; role: string }) => { roles.set(row.user_id, row.role) },
      updateStaffRoleAssignments: async (row: { id: string; role: string }) => { roles.set(row.id.replace("assignment_", ""), row.role) },
      deleteStaffRoleAssignments: async (id: string) => { roles.delete(id.replace("assignment_", "")) },
      createStaffAuditEntries: async (row: Record<string, unknown>) => { audits.push(row); return { id: `audit_${audits.length}` } },
    }) },
    [ContainerRegistrationKeys.QUERY]: { resolve: () => ({ graph: async () => ({ data: [] }) }) },
    [ContainerRegistrationKeys.REMOTE_QUERY]: { resolve: () => async () => [] },
    [ContainerRegistrationKeys.LINK]: { resolve: () => ({ getLinkModule: () => undefined, dismiss: async () => undefined }) },
    event_bus: { resolve: () => ({ emit: async () => undefined, clearGroupedEvents: async () => undefined, releaseGroupedEvents: async () => {
      await opts.onRelease?.(f)
      if (opts.release === "fails") throw new Error("event release failure")
    } }) },
    logger: { resolve: () => ({ error: () => undefined, warn: () => undefined, info: () => undefined }) },
  })
  return f
}
type Fixture = ReturnType<typeof fixture>

function response() {
  const res = { statusCode: 200, body: undefined as unknown, locals: {}, status: (code: number) => { res.statusCode = code; return res }, json: (body: unknown) => { res.body = body; return res } }
  return res
}

async function accept(f: Fixture) {
  const res = response()
  await acceptInvite({ scope: f.scope, auth_context: { auth_identity_id: "auth_pending" }, validatedBody: {}, filterableFields: { token: "test-invite" } } as never, res as never)
  return res
}

/** No account the invitee can use: none exists, or the gate refuses it. Never read-only, never full access. */
async function expectNoUsableAccount(f: Fixture) {
  const id = f.created.id
  if (id && f.live.has(id)) {
    forgetRole(id)
    await expect(roleOf(f.scope as never, id, true)).rejects.toMatchObject({ type: MedusaError.Types.UNAUTHORIZED })
  }
  expect(f.authMeta.get("auth_pending")?.user_id).toBeUndefined()
}

function gateResponse() {
  return Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: true, locals: {}, end: () => undefined, json: (b: unknown) => b })
}

/** The real staff gate on a real admin URL, as a signed-in user. Resolves with the error it passed on, if any. */
async function gate(f: Fixture, method: string, url: string, actorId: string, body: unknown = {}, then?: () => unknown) {
  const req = { method, originalUrl: url, url, body, validatedBody: body, scope: f.scope, headers: {}, query: {}, socket: { remoteAddress: "127.0.0.1" }, auth_context: { actor_id: actorId, actor_type: "user" } }
  let outcome: { error?: unknown; passed: boolean; handled?: unknown } = { passed: false }
  await staffGate(req as never, gateResponse() as never, ((error?: unknown) => {
    if (error) outcome = { error, passed: false }
    else outcome = { passed: true, handled: then?.() }
  }) as never)
  return outcome
}

/** The real self-edit route (POST /admin/users/<own id>), admitted by the real gate, run in the gate's context. */
async function selfEdit(f: Fixture, userId: string, body: Record<string, unknown>) {
  const res = response()
  let run: Promise<unknown> | undefined
  const admitted = await gate(f, "POST", `/admin/users/${userId}`, userId, body, () => {
    run = updateUser({ scope: f.scope, params: { id: userId }, validatedBody: body, body, queryConfig: { fields: ["id"] }, auth_context: { actor_id: userId, actor_type: "user" } } as never, res as never)
    run.catch(() => undefined)
  })
  return { admitted, run, res }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  return { promise, resolve }
}

const status = (error: unknown) => getHttpResponseFromError(error as Error).statusCode

function expectRefusalAudit(f: Fixture, code: string) {
  const row = f.audits.find((a) => a.action === "staff.invite_accept_refused")
  expect(row).toMatchObject({ outcome: "denied", target_type: "invite", target_id: "invite_pending", summary: `reason=${code}` })
  expect(JSON.stringify(row)).not.toMatch(/@/)
}

const originalCreationRun = MedusaWorkflow.getWorkflow(createUsersWorkflowId).run
const originalMode = process.env.STAFF_UNASSIGNED_ACCESS
beforeEach(() => {
  guardDirectStaffCreation()
  forgetRole()
})
afterEach(() => {
  MedusaWorkflow.getWorkflow(createUsersWorkflowId).run = originalCreationRun
  if (originalMode === undefined) delete process.env.STAFF_UNASSIGNED_ACCESS
  else process.env.STAFF_UNASSIGNED_ACCESS = originalMode
  jest.restoreAllMocks()
})

const MODES = ["read_only", "full"] as const
const setMode = (mode: typeof MODES[number]) => {
  if (mode === "full") process.env.STAFF_UNASSIGNED_ACCESS = "full"
  else delete process.env.STAFF_UNASSIGNED_ACCESS
}

describe.each(MODES)("invite role acceptance (unassigned access %s)", (mode) => {
  beforeEach(() => setMode(mode))

  it("a valid invite gives the account its role and completes; no marker is written to user metadata", async () => {
    const f = fixture()
    const res = await accept(f)
    expect(res.statusCode).toBe(200)
    const id = f.created.id
    expect(id).toMatch(/^user_/)
    expect(f.roles.get(id)).toBe("catalog")
    expect(Object.keys(f.userMeta.get(id) ?? {}).filter((k) => k.startsWith("staff_"))).toEqual([])
    expect(f.pending.has(id)).toBe(false)
    expect(f.authMeta.get("auth_pending")?.user_id).toBe(id)
    expect(f.invites.deleted).toBe(true)
    expect(await roleOf(f.scope as never, id, true)).toBe("catalog")
  })

  it("the account is recorded as pending before the user row exists, and refused while the acceptance runs", async () => {
    let seen: unknown
    const f = fixture({ onCreate: (fx) => { seen = { ...fx.pending.get(fx.created.id) } } })
    await accept(f)
    expect(seen).toMatchObject({ invite: "invite_pending", completed: false })
  })

  it("a pending account is refused even with a role row", async () => {
    const f = fixture()
    f.live.add("user_x")
    f.roles.set("user_x", "catalog")
    f.pending.set("user_x", { invite: "invite_pending", completed: false })
    await expect(roleOf(f.scope as never, "user_x", true)).rejects.toMatchObject({ type: MedusaError.Types.UNAUTHORIZED })
    for (const [method, url] of [["GET", "/admin/users/me"], ["GET", "/admin/staff/me"], ["POST", "/admin/users/user_x"]] as const) {
      const outcome = await gate(f, method, url, "user_x")
      expect(outcome.passed).toBe(false)
      expect(status(outcome.error)).toBe(401)
    }
  })

  it("inviter demoted before acceptance: refused before anything is created", async () => {
    const f = fixture()
    f.roles.set("user_manager", "support")
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    expect(res.body).toMatchObject({ code: "inviter_not_allowed" })
    expect(f.calls.createUsers).toBe(0)
    expect(f.invites.deleted).toBe(false)
    expect(f.pending.size).toBe(0)
    await expectNoUsableAccount(f)
    expectRefusalAudit(f, "inviter_not_allowed")
  })

  it("inviter removed before acceptance: refused, nothing created", async () => {
    const f = fixture()
    f.live.delete("user_manager")
    f.roles.delete("user_manager")
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    expect(f.calls.createUsers).toBe(0)
    await expectNoUsableAccount(f)
    expectRefusalAudit(f, "inviter_not_allowed")
  })

  it("the pending row cannot be written: refused before anything is created", async () => {
    const f = fixture({ openFails: true })
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    expect(res.body).toMatchObject({ code: "settle_failed" })
    expect(f.calls.createUsers).toBe(0)
    expectRefusalAudit(f, "settle_failed")
  })

  it("inviter demoted while the account is being created: the whole acceptance is rolled back", async () => {
    const f = fixture({ onCreate: (fx) => fx.roles.set("user_manager", "support") })
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    expect(res.body).toMatchObject({ code: "inviter_not_allowed" })
    expect(f.live.has(f.created.id)).toBe(false)
    expect(f.roles.has(f.created.id)).toBe(false)
    expect(f.pending.has(f.created.id)).toBe(false)
    expect(f.invites).toMatchObject({ deleted: false, restored: true })
    await expectNoUsableAccount(f)
    expectRefusalAudit(f, "inviter_not_allowed")
  })

  it("inviter removed while the account is being created: rolled back", async () => {
    const f = fixture({ onCreate: (fx) => { fx.live.delete("user_manager"); fx.roles.delete("user_manager") } })
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    expect(f.live.has(f.created.id)).toBe(false)
    expect(f.invites.restored).toBe(true)
    await expectNoUsableAccount(f)
  })

  it("role assignment throws: rolled back with role_assignment_failed", async () => {
    const f = fixture({ assignment: "throws" })
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    expect(res.body).toMatchObject({ code: "role_assignment_failed" })
    expect(f.live.has(f.created.id)).toBe(false)
    expect(f.invites.restored).toBe(true)
    await expectNoUsableAccount(f)
    expectRefusalAudit(f, "role_assignment_failed")
  })

  it.each(["null", "throws"] as const)("invite lookup %s: refused, never treated as an invite with no role", async (lookup) => {
    const f = fixture({ lookup })
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    expect(res.body).toMatchObject({ code: "invite_lookup_failed" })
    expect(f.calls.createUsers).toBe(0)
    expect(f.roles.size).toBe(2)
    await expectNoUsableAccount(f)
  })

  it("an invalid token keeps the core's opaque 401", async () => {
    const f = fixture({ lookup: "invalid-token" })
    const res = await accept(f)
    expect(res.statusCode).toBe(401)
    expect(f.calls.createUsers).toBe(0)
  })

  it("a malformed role-bearing invite is refused", async () => {
    const f = fixture({ inviteMeta: { staff_role: "superuser", invited_by: "user_manager" } })
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    expect(res.body).toMatchObject({ code: "invite_role_invalid" })
    expect(f.calls.createUsers).toBe(0)
  })

  it("event release fails after the role was given: refused again, role withdrawn, account rolled back", async () => {
    const f = fixture({ release: "fails" })
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    expect(res.body).toMatchObject({ code: "settle_failed" })
    expect(f.roles.has(f.created.id)).toBe(false)
    expect(f.live.has(f.created.id)).toBe(false)
    expect(f.pending.has(f.created.id)).toBe(false)
    await expectNoUsableAccount(f)
    expectRefusalAudit(f, "settle_failed")
  })

  it("if the rollback itself fails the account stays pending and the gate refuses it on every route", async () => {
    const f = fixture({ assignment: "throws", deleteFails: true })
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    const id = f.created.id
    expect(f.live.has(id)).toBe(true)
    expect(f.roles.has(id)).toBe(false)
    expect(f.pending.get(id)).toMatchObject({ completed: false })
    // Without the pending row this account would read ordinary screens (or everything under full access).
    expect(roleCan(null, "admin.read")).toBe(true)
    forgetRole(id)
    await expect(roleOf(f.scope as never, id, true)).rejects.toMatchObject({ type: MedusaError.Types.UNAUTHORIZED })
  })

  it("review 2 finding 1: a self-edit queued during acceptance, then event-release failure and failed deletion, gains nothing", async () => {
    const reached = deferred()
    const proceed = deferred()
    let once = false
    const f = fixture({
      release: "fails", deleteFails: true,
      onRelease: async () => {
        if (once) return
        once = true
        reached.resolve()
        await proceed.promise
      },
    })
    const accepting = accept(f)
    await reached.promise
    const id = f.created.id
    // The acceptance has completed (role given) and is releasing its events: the invitee's token is usable now, so
    // the real gate admits a self-edit of its own record that tries to clear staff state, and it queues on the lock.
    expect(f.roles.get(id)).toBe("catalog")
    const edit = await selfEdit(f, id, { first_name: "Changed", metadata: { note: "mine" } })
    expect(edit.admitted.passed).toBe(true)
    proceed.resolve()
    const res = await accepting
    expect(res.statusCode).toBe(403)
    expect(f.live.has(id)).toBe(true)
    // The queued self-edit resumes after the rollback and is refused: nothing it sent was written.
    const error = await edit.run!.then(() => undefined, (e) => e)
    expect(status(error)).toBe(401)
    expect(f.userMeta.get(id)?.note).toBeUndefined()
    // The surviving account holds no usable access in either mode: every route, including its own record, is 401.
    expect(f.pending.get(id)).toMatchObject({ completed: false })
    expect(f.roles.has(id)).toBe(false)
    for (const [method, url] of [["GET", "/admin/users/me"], ["GET", "/admin/staff/me"], ["GET", "/admin/products"], ["POST", `/admin/users/${id}`]] as const) {
      const outcome = await gate(f, method, url, id, { metadata: {} })
      expect(`${method} ${url} ${status(outcome.error)}`).toBe(`${method} ${url} 401`)
    }
  })

  it("the role withdrawal also fails during that rollback: the account is still refused", async () => {
    const f = fixture({ release: "fails", deleteFails: true, withdrawFails: true })
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    const id = f.created.id
    expect(f.roles.get(id)).toBe("catalog")
    await expect(roleOf(f.scope as never, id, true)).rejects.toMatchObject({ type: MedusaError.Types.UNAUTHORIZED })
  })

  it("event release fails: the rollback outcome is audited with ids and a fixed reason code", async () => {
    const f = fixture({ release: "fails" })
    await accept(f)
    const row = f.audits.find((a) => a.action === "staff.invite_rollback")
    expect(row).toMatchObject({ target_type: "user", target_id: f.created.id, summary: "reason=role_withdrawn" })
    expect(JSON.stringify(row)).not.toMatch(/@/)
  })

  // Review 3: every branch of the rollback after a COMPLETED acceptance (role given, a token may already exist).
  // reopen ok/fails x withdraw ok/fails x delete ok/fails. When reopening fails, withdrawal is never attempted, so the
  // withdraw axis collapses there; both values are still run to prove the result does not depend on it.
  const BRANCHES = [false, true].flatMap((reopenFails) => [false, true].flatMap((withdrawFails) =>
    [false, true].map((deleteFails) => ({ reopenFails, withdrawFails, deleteFails }))))
  it.each(BRANCHES)("rollback branch %o: no account with access beyond the invited role", async (branch) => {
    const f = fixture({ release: "fails", ...branch })
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    const id = f.created.id
    forgetRole(id)
    if (!f.live.has(id)) {
      // User removed: a token for it is refused by the gate (no live user).
      expect(branch.deleteFails).toBe(false)
      await expect(roleOf(f.scope as never, id, true)).rejects.toBeTruthy()
      return
    }
    if (!branch.reopenFails) {
      // Refused again: pending row, 401 on every route whatever role row remains.
      expect(f.pending.get(id)).toMatchObject({ completed: false })
      await expect(roleOf(f.scope as never, id, true)).rejects.toMatchObject({ type: MedusaError.Types.UNAUTHORIZED })
      for (const url of ["/admin/users/me", "/admin/products"]) {
        expect(status((await gate(f, "GET", url, id)).error)).toBe(401)
      }
      return
    }
    // Reopening failed and the user survived: the role is NEVER withdrawn, so the account holds exactly the invited
    // role (catalog), never the unassigned default (admin.read, or everything under full access).
    expect(f.roles.get(id)).toBe("catalog")
    expect(await roleOf(f.scope as never, id, true)).toBe("catalog")
    expect((await gate(f, "GET", "/admin/customers", id)).error).toBeTruthy()
    expect(status((await gate(f, "GET", "/admin/customers", id)).error)).toBe(403)
    const row = f.audits.find((a) => a.action === "staff.invite_rollback")
    expect(row).toMatchObject({ target_type: "user", target_id: id, summary: "reason=reopen_failed_role_kept" })
  })

  // Review 4 (high): a request that observed the COMPLETED acceptance and then, in a separate read, found no role
  // (because the rollback reopened and withdrew it in between) used to get unassigned access. Authorization now
  // comes from one snapshot; these pause a request exactly between where those two reads were, run the whole
  // rollback, then resume it. It must be refused or hold exactly the invited role (catalog), never no role.
  const PAUSED = [false, true].flatMap((deleteFails) => [false, true].flatMap((warm) =>
    ["/admin/regions", "/admin/customers", "/admin/users/me"].map((url) => ({ deleteFails, warm, url }))))
  it.each(PAUSED)("review 4: a GET paused between the acceptance and role reads during rollback never gains unassigned access %o", async ({ deleteFails, warm, url }) => {
    const reached = deferred()
    const resume = deferred()
    let request: Promise<{ error?: unknown; passed: boolean }> | undefined
    const f = fixture({
      release: "fails", deleteFails,
      pauseAfterAcceptanceRead: { reached: reached.resolve, resume: resume.promise },
      onRelease: async (fx) => {
        if (request) return
        const id = fx.created.id
        // The acceptance has committed (role and completion); the invitee's token works now.
        expect(fx.roles.get(id)).toBe("catalog")
        expect(fx.pending.get(id)).toMatchObject({ completed: true })
        // "warm": an earlier request of the same account ran first (a role cache would hold catalog).
        if (warm) expect(await roleOf(fx.scope as never, id)).toBe("catalog")
        fx.pauseFor.id = id
        request = gate(fx, "GET", url, id)
        await reached.promise
      },
    })
    const res = await accept(f)
    expect(res.statusCode).toBe(403)
    const id = f.created.id
    // The rollback finished while the request was paused: refused again and the role withdrawn.
    expect(f.roles.has(id)).toBe(false)
    resume.resolve()
    const outcome = await request!
    // /admin/regions needs admin.read (unassigned default has it, catalog does not); /admin/customers needs
    // customers.view (unassigned under full access has it, catalog does not); /admin/users/me is open to catalog.
    if (url === "/admin/users/me") {
      expect(outcome.passed || status(outcome.error) === 401).toBe(true)
    } else {
      expect(outcome.passed).toBe(false)
      expect([401, 403]).toContain(status(outcome.error))
    }
    // Any later request is refused (pending) or finds no account.
    if (f.live.has(id)) expect(status((await gate(f, "GET", url, id)).error)).toBe(401)
  })

  it.each([false, true])("review 4: the role lookup paused during rollback returns the invited role or refuses, never no role (delete fails %s)", async (deleteFails) => {
    const reached = deferred()
    const resume = deferred()
    let lookup: Promise<{ role?: string | null; error?: unknown }> | undefined
    const f = fixture({
      release: "fails", deleteFails,
      pauseAfterAcceptanceRead: { reached: reached.resolve, resume: resume.promise },
      onRelease: async (fx) => {
        if (lookup) return
        fx.pauseFor.id = fx.created.id
        lookup = roleOf(fx.scope as never, fx.created.id).then((role) => ({ role }), (error) => ({ error }))
        await reached.promise
      },
    })
    await accept(f)
    resume.resolve()
    const result = await lookup!
    if (result.error) expect(result.error).toMatchObject({ type: MedusaError.Types.UNAUTHORIZED })
    else expect(result.role).toBe("catalog")
  })

  it("review 4: nothing is cached, so a role change or withdrawal by another process is seen on the very next request", async () => {
    const f = fixture()
    expect((await accept(f)).statusCode).toBe(200)
    const id = f.created.id
    expect(await roleOf(f.scope as never, id)).toBe("catalog")
    // Another process changes storage; this process is not told (no forgetRole).
    f.roles.set(id, "support")
    expect(await roleOf(f.scope as never, id)).toBe("support")
    f.pending.set(id, { invite: "invite_pending", completed: false })
    f.roles.delete(id)
    await expect(roleOf(f.scope as never, id)).rejects.toMatchObject({ type: MedusaError.Types.UNAUTHORIZED })
    expect(status((await gate(f, "GET", "/admin/regions", id)).error)).toBe(401)
  })

  it("reopen fails: withdrawal is not attempted but the workflow is still cancelled", async () => {
    const f = fixture({ release: "fails", reopenFails: true })
    expect((await accept(f)).statusCode).toBe(403)
    expect(f.calls.withdraw).toBe(0)
    expect(f.live.has(f.created.id)).toBe(false)
    expect(f.invites.restored).toBe(true)
    expectRefusalAudit(f, "settle_failed")
  })

  it("review 2 finding 2: completed acceptance, failed cleanup, then the owner removes the role: normal unassigned access, not 401", async () => {
    const f = fixture({ settleFails: 1 })
    const res = await accept(f)
    expect(res.statusCode).toBe(200)
    const id = f.created.id
    // The cleanup failed, but completion committed with the role: the leftover row refuses nothing.
    expect(f.pending.get(id)).toMatchObject({ completed: true })
    expect(await roleOf(f.scope as never, id, true)).toBe("catalog")
    // The lookup reconciled the leftover row away.
    expect(f.pending.has(id)).toBe(false)
    f.roles.delete(id)
    expect(await roleOf(f.scope as never, id, true)).toBeNull()
    const me = await gate(f, "GET", "/admin/users/me", id)
    expect(me.passed).toBe(true)
  })

  it("completed acceptance with a cleanup that keeps failing: still usable, and unassigned after role removal", async () => {
    const f = fixture({ settleFails: 100 })
    expect((await accept(f)).statusCode).toBe(200)
    const id = f.created.id
    f.roles.delete(id)
    expect(await roleOf(f.scope as never, id, true)).toBeNull()
    expect((await gate(f, "GET", "/admin/staff/me", id)).passed).toBe(true)
  })

  it.each([
    ["sets a staff key", { metadata: { staff_invite_pending: null } }],
    ["forges a staff key", { metadata: { staff_role: "owner" } }],
    ["uses another case", { metadata: { STAFF_Invite_Pending: "x" } }],
  ])("a self-edit that %s is refused with 403 and writes nothing", async (_name, body) => {
    const f = fixture()
    expect((await accept(f)).statusCode).toBe(200)
    const id = f.created.id
    const edit = await selfEdit(f, id, body)
    expect(edit.admitted.passed).toBe(true)
    const error = await edit.run!.then(() => undefined, (e) => e)
    expect(status(error)).toBe(403)
    expect(Object.keys(f.userMeta.get(id) ?? {})).toEqual([])
  })

  it("a self-edit cannot clear an existing staff key by replacing metadata, and ordinary edits keep it", async () => {
    const f = fixture()
    expect((await accept(f)).statusCode).toBe(200)
    const id = f.created.id
    f.userMeta.set(id, { staff_kept: "server" })
    const cleared = await selfEdit(f, id, { metadata: null })
    expect(status(await cleared.run!.then(() => undefined, (e) => e))).toBe(403)
    expect(f.userMeta.get(id)).toEqual({ staff_kept: "server" })
    const ordinary = await selfEdit(f, id, { metadata: { theme: "dark" } })
    await ordinary.run
    expect(f.userMeta.get(id)).toEqual({ theme: "dark", staff_kept: "server" })
  })

  it("a core invite with no staff role is unchanged: account created without a role or pending row", async () => {
    const f = fixture({ inviteMeta: null })
    const res = await accept(f)
    expect(res.statusCode).toBe(200)
    expect(f.roles.has(f.created.id)).toBe(false)
    expect(f.pending.size).toBe(0)
    expect(await roleOf(f.scope as never, f.created.id, true)).toBeNull()
  })
})

describe("refusal routes answer 403", () => {
  it("a manager giving the manager role is refused with 403", async () => {
    const f = fixture()
    f.live.add("user_support")
    f.roles.set("user_support", "support")
    const error = await changeRole({ scope: f.scope, params: { userId: "user_support" }, body: { role: "manager" }, auth_context: { actor_type: "user", actor_id: "user_manager" } } as never, response() as never).catch((e) => e)
    expect(error).toBeInstanceOf(MedusaError)
    expect(status(error)).toBe(403)
    expect(f.roles.get("user_support")).toBe("support")
  })

  it("a manager changing the owner is refused with 403", async () => {
    const f = fixture()
    const error = await changeRole({ scope: f.scope, params: { userId: "user_owner" }, body: { role: "support" }, auth_context: { actor_type: "user", actor_id: "user_manager" } } as never, response() as never).catch((e) => e)
    expect(status(error)).toBe(403)
    expect(f.roles.get("user_owner")).toBe("owner")
  })

  it.each(["owner", "manager"])("a manager inviting a(n) %s is refused with 403", async (role) => {
    const f = fixture()
    const error = await sendInvite({ scope: f.scope, body: { email: "new@example.com", role }, auth_context: { actor_type: "user", actor_id: "user_manager" } } as never, response() as never).catch((e) => e)
    expect(status(error)).toBe(403)
  })
})
