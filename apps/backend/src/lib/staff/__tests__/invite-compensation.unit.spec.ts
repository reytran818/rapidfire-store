import { setFixtureStaffRole, assignFixtureStaffRole } from "./role-fixture"
import { acceptInviteWorkflow, createUsersWorkflowId } from "@medusajs/core-flows"
import { MedusaWorkflow } from "@medusajs/framework/workflows-sdk"
import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { POST as acceptInvite } from "../../../api/admin/invites/accept/route"
import { POST as updateUser, DELETE as deleteUser } from "../../../api/admin/users/[id]/route"
import { POST as providerUser } from "../../../api/auth/[auth_provider]/user/route"
import { POST as cloudUser } from "../../../api/cloud/auth/users/route"
import { POST as changeRole } from "../../../api/admin/staff/roles/[userId]/route"
import assignStaffRole from "../../../scripts/assign-staff-role"
import { guardDirectStaffCreation } from "../account-creation"
import { composedAccessSnapshot } from "./access-snapshot-fixture"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

// Keep Medusa's workflow, nested user creation and compensation real. Replace only module I/O.
function fixture(failure: "step" | "events" | "success" = "step", provider = "cloud", existing = false) {
  const live = new Set(existing ? ["user_owner", "user_pending"] : ["user_owner"])
  const statuses = new Map<string, string>()
  const roles = new Map([["user_owner", "owner"]])
  const metadata = new Map<string, Record<string, unknown>>([
    ["auth_owner", { user_id: "user_owner" }], ["auth_pending", {}],
  ])
  const releasing = deferred()
  const releaseEvents = deferred()
  const bound = deferred()
  const failed = deferred()
  const compensating = deferred()
  const deleteUser = deferred()
  let queue = Promise.resolve()
  const scope = createMedusaContainer()
  scope.register({
    [Modules.LOCKING]: { resolve: () => ({ execute: (_key: string, action: () => Promise<unknown>) => {
      const result = queue.then(action)
      queue = result.then(() => undefined, () => undefined)
      return result
    } }) },
    [Modules.USER]: { resolve: () => ({
      validateInviteToken: async () => ({ id: "invite_pending", email: "pending@example.com" }),
      createUsers: async () => { live.add("user_pending"); return [{ id: "user_pending", email: "pending@example.com" }] },
      listUsers: async (f: { id?: string | string[] }) => [...live].filter((id) => !f.id || (Array.isArray(f.id) ? f.id.includes(id) : id === f.id)).map((id) => ({ id, email: id === "user_pending" ? "pending@example.com" : "owner@example.com", metadata: { status: statuses.get(id) } })),
      updateUsers: async (rows: Array<{ id: string; metadata?: { status?: string } }>) => {
        for (const row of rows) {
          if (row.metadata?.status) statuses.set(row.id, row.metadata.status)
        }
        return rows
      },
      softDeleteUsers: async (ids: string[]) => { for (const id of ids) live.delete(id) },
      restoreUsers: async (ids: string[]) => { for (const id of ids) live.add(id) },
      softDeleteInvites: async () => { await failed.promise; if (failure === "step") throw new Error("late invite deletion failure") },
      restoreInvites: async () => undefined,
      deleteUsers: async (ids: string[]) => {
        compensating.resolve()
        await deleteUser.promise
        for (const id of ids) live.delete(id)
      },
    }) },
    [Modules.AUTH]: { resolve: () => ({
      retrieveAuthIdentity: async (id: string) => ({ id, app_metadata: { ...metadata.get(id) } }),
      updateAuthIdentities: async (row: { id: string; app_metadata: Record<string, unknown> }) => {
        if (existing && row.id === "auth_pending" && !row.app_metadata.user_id) {
          compensating.resolve()
          await deleteUser.promise
        }
        metadata.set(row.id, { ...row.app_metadata })
        if (row.id === "auth_pending" && row.app_metadata.user_id === "user_pending") bound.resolve()
      },
      listAuthIdentities: async (f: { app_metadata: { user_id: string } }) => [...metadata].filter(([, value]) => value.user_id === f.app_metadata.user_id).map(([id]) => ({ id })),
    }) },
    staff: { resolve: () => ({
      setStaffRole: (userId: string, role: string | null, actorId: string | null) => setFixtureStaffRole(scope, userId, role, actorId),
      assignStaffRole: (userId: string, role: string | null, actor: { id: string; type: "user" | "api-key" }) => assignFixtureStaffRole(scope, userId, role, actor),
      markRoleAlertDelivered: async () => undefined,
      pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async (f: { user_id?: string; role?: string }) => [...roles].filter(([id, role]) => (!f.user_id || id === f.user_id) && (!f.role || role === f.role)).map(([user_id, role]) => ({ id: `assignment_${user_id}`, user_id, role })),
      createStaffRoleAssignments: async (row: { user_id: string; role: string }) => { roles.set(row.user_id, row.role) },
      updateStaffRoleAssignments: async (row: { id: string; role: string }) => { roles.set(row.id.replace("assignment_", ""), row.role) },
      deleteStaffRoleAssignments: async (id: string) => { roles.delete(id.replace("assignment_", "")) },
      createStaffAuditEntries: async () => ({ id: "audit_test" }),
    }) },
    [ContainerRegistrationKeys.QUERY]: { resolve: () => ({ graph: async (q: { entity: string }) => ({
      data: q.entity === "auth_identity" ? [{ provider_identities: [{ provider }] }] : existing ? [{ id: "user_pending" }] : [],
    }) }) },
    [ContainerRegistrationKeys.REMOTE_QUERY]: { resolve: () => async () => [] },
    [ContainerRegistrationKeys.LINK]: { resolve: () => ({ getLinkModule: () => undefined, dismiss: async () => undefined }) },
    event_bus: { resolve: () => ({ emit: async () => undefined, clearGroupedEvents: async () => undefined, releaseGroupedEvents: async () => {
      if (failure === "events") { releasing.resolve(); await releaseEvents.promise; throw new Error("event release failure") }
    } }) },
    logger: { resolve: () => ({ error: () => undefined, warn: () => undefined }) },
  })
  return { scope, live, roles, statuses, metadata, bound, failed, compensating, deleteUser, releasing, releaseEvents }
}

function response() {
  const res = { statusCode: 200, locals: {}, status: (code: number) => { res.statusCode = code; return res }, json: (_body: unknown) => undefined }
  return res
}

const originalCreationRun = MedusaWorkflow.getWorkflow(createUsersWorkflowId).run
beforeEach(() => guardDirectStaffCreation())
afterEach(() => {
  MedusaWorkflow.getWorkflow(createUsersWorkflowId).run = originalCreationRun
  jest.restoreAllMocks()
})

it.each(["route", "script"])("holds the actual invite compensation before a queued %s owner grant", async (path) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture()
  const res = response()
  const acceptance = acceptInvite({ scope: f.scope, auth_context: { auth_identity_id: "auth_pending" }, validatedBody: {}, filterableFields: { token: "test-invite" } } as never, res as never)
  await Promise.race([f.bound.promise, acceptance.then(() => { throw new Error("Acceptance finished before binding the identity") })])
  const assignment = path === "route"
    ? changeRole({ scope: f.scope, params: { userId: "user_pending" }, body: { role: "owner" }, auth_context: { actor_type: "user", actor_id: "user_owner" } } as never, response() as never)
    : assignStaffRole({ container: f.scope, args: ["--email=pending@example.com", "--role=owner"] } as never)
  const result = Promise.allSettled([assignment])
  f.failed.resolve()
  await f.compensating.promise
  await new Promise<void>((resolve) => setImmediate(resolve))
  const grantedDuringRollback = f.roles.has("user_pending")
  f.deleteUser.resolve()
  await acceptance
  expect(grantedDuringRollback).toBe(false)
  expect(res.statusCode).toBe(401)
  expect((await result)[0]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/does not exist/) }) })
  expect([...f.live]).toEqual(["user_owner"])
  expect(f.roles.get("user_owner")).toBe("owner")
  expect(f.metadata.get("auth_pending")?.user_id).toBeUndefined()
})

it("characterizes the installed invite workflow's late failure and user compensation", async () => {
  const f = fixture()
  f.failed.resolve()
  f.deleteUser.resolve()
  const result = await acceptInviteWorkflow(f.scope).run({ input: { invite_token: "test-invite", auth_identity_id: "auth_pending", user: {} }, throwOnError: false })
  expect(result.errors?.[0].error).toMatchObject({ message: "late invite deletion failure" })
  expect(result.transaction.getState()).toBe("reverted")
  expect([...f.live]).toEqual(["user_owner"])
  expect(f.metadata.get("auth_pending")?.user_id).toBeUndefined()
})

it.each(["route", "script"])("keeps event-release rollback inside the owner lock before a %s grant", async (path) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture("events")
  const res = response()
  const acceptance = acceptInvite({ scope: f.scope, auth_context: { auth_identity_id: "auth_pending" }, validatedBody: {}, filterableFields: { token: "test-invite" } } as never, res as never)
  await f.bound.promise
  f.failed.resolve()
  await f.releasing.promise
  const assignment = path === "route"
    ? changeRole({ scope: f.scope, params: { userId: "user_pending" }, body: { role: "owner" }, auth_context: { actor_type: "user", actor_id: "user_owner" } } as never, response() as never)
    : assignStaffRole({ container: f.scope, args: ["--email=pending@example.com", "--role=owner"] } as never)
  const result = Promise.allSettled([assignment])
  await new Promise<void>((resolve) => setImmediate(resolve))
  const grantedBeforeEventsSettled = f.roles.has("user_pending")
  f.releaseEvents.resolve()
  await f.compensating.promise
  f.deleteUser.resolve()
  await acceptance
  await result
  expect(grantedBeforeEventsSettled).toBe(false)
  expect(res.statusCode).toBe(401)
  expect([...f.live]).toEqual(["user_owner"])
  expect(f.metadata.get("auth_pending")?.user_id).toBeUndefined()
})


const exits = ["delete", "deactivate", "route-demote", "route-remove", "script-demote", "script-remove"] as const

function exitOwner(f: ReturnType<typeof fixture>, path: typeof exits[number]) {
  const req = { scope: f.scope, params: { id: "user_owner", userId: "user_owner" }, auth_context: { actor_type: "user", actor_id: "user_operator" }, queryConfig: { fields: ["id"] } }
  if (path === "delete") return deleteUser(req as never, response() as never)
  if (path === "deactivate") return updateUser({ ...req, validatedBody: { metadata: { status: "DEACTIVATED" } } } as never, response() as never)
  const role = path.endsWith("remove") ? null : "support"
  return path.startsWith("script")
    ? assignStaffRole({ container: f.scope, args: ["--email=owner@example.com", `--role=${role ?? "none"}`] } as never)
    : changeRole({ ...req, body: { role } } as never, response() as never)
}

it.each(["step", "events"].flatMap((failure) => exits.map((path) => [failure, path] as const)))("holds real invite %s compensation through the %s exit", async (failure, path) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture(failure as "step" | "events")
  const acceptance = acceptInvite({ scope: f.scope, auth_context: { auth_identity_id: "auth_pending" }, validatedBody: {}, filterableFields: { token: "test-invite" } } as never, response() as never)
  await f.bound.promise
  // Even a stale pending assignment must never count until acceptance settles.
  f.roles.set("user_pending", "owner")
  const mutation = Promise.allSettled([exitOwner(f, path)])
  f.failed.resolve()
  if (failure === "events") { await f.releasing.promise; f.releaseEvents.resolve() }
  await f.compensating.promise
  await new Promise<void>((resolve) => setImmediate(resolve))
  const retainedDuringCompensation = f.live.has("user_owner") && f.roles.get("user_owner") === "owner" && !f.statuses.has("user_owner")
  f.deleteUser.resolve()
  await acceptance
  expect(retainedDuringCompensation).toBe(true)
  expect((await mutation)[0]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/Keep at least one owner/) }) })
  expect([...f.live]).toEqual(["user_owner"])
})

it.each(["provider", "cloud"].flatMap((creator) => ["create", "link"].flatMap((kind) => exits.map((path) => [creator, kind, path] as const))))("holds real %s %s event rollback through the %s exit", async (creator, kind, path) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture("events", "cloud", kind === "link")
  const handler = creator === "provider" ? providerUser : cloudUser
  const creation = Promise.allSettled([handler({ scope: f.scope, params: { auth_provider: "cloud" }, auth_context: { auth_identity_id: "auth_pending", user_metadata: { email: "pending@example.com" } } } as never, response() as never)])
  await f.bound.promise
  await f.releasing.promise
  f.roles.set("user_pending", "owner")
  const mutation = Promise.allSettled([exitOwner(f, path)])
  f.releaseEvents.resolve()
  await f.compensating.promise
  await new Promise<void>((resolve) => setImmediate(resolve))
  const retainedDuringCompensation = f.live.has("user_owner") && f.roles.get("user_owner") === "owner" && !f.statuses.has("user_owner")
  f.deleteUser.resolve()
  expect((await creation)[0]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: "event release failure" }) })
  expect(retainedDuringCompensation).toBe(true)
  expect((await mutation)[0]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/Keep at least one owner/) }) })
  expect([...f.live]).toEqual(kind === "link" ? ["user_owner", "user_pending"] : ["user_owner"])
  expect(f.metadata.get("auth_pending")?.user_id).toBeUndefined()
})


it.each(["provider", "cloud", "invite"])("allows an owner handoff after real %s creation settles", async (creator) => {
  const f = fixture("success", creator === "provider" ? "test_provider" : "cloud")
  f.failed.resolve()
  const res = response()
  if (creator === "invite") {
    await acceptInvite({ scope: f.scope, auth_context: { auth_identity_id: "auth_pending" }, validatedBody: { email: null }, filterableFields: { token: "test-invite" } } as never, res as never)
  } else {
    const handler = creator === "provider" ? providerUser : cloudUser
    await handler({ scope: f.scope, params: { auth_provider: "test_provider" }, auth_context: { auth_identity_id: "auth_pending", user_metadata: { email: "pending@example.com" } } } as never, res as never)
  }
  expect(res.statusCode).toBe(200)
  await changeRole({ scope: f.scope, params: { userId: "user_pending" }, body: { role: "owner" }, auth_context: { actor_type: "user", actor_id: "user_owner" } } as never, response() as never)
  await exitOwner(f, "route-demote")
  expect(f.roles.get("user_pending")).toBe("owner")
  expect(f.roles.get("user_owner")).toBe("support")
  expect(f.metadata.get("auth_pending")?.user_id).toBe("user_pending")
})

it.each(["provider", "cloud"].flatMap((creator) => ["registered", "missing-email", "wrong-provider"].map((state) => [creator, state] as const)))("keeps the core %s registration check for %s", async (creator, state) => {
  const f = fixture("success", state === "wrong-provider" ? "different_provider" : "cloud")
  const handler = creator === "provider" ? providerUser : cloudUser
  await expect(handler({ scope: f.scope, params: { auth_provider: "cloud" }, auth_context: {
    actor_id: state === "registered" ? "user_owner" : undefined,
    auth_identity_id: "auth_pending", user_metadata: state === "missing-email" ? {} : { email: "pending@example.com" },
  } } as never, response() as never)).rejects.toThrow(/already registered|Email is required|Only cloud identities/)
  expect([...f.live]).toEqual(["user_owner"])
  expect(f.metadata.get("auth_pending")?.user_id).toBeUndefined()
})

it.each(["invite", "provider", "cloud"])("settles nested %s creation with the native engine guard installed", async (creator) => {
  const registered = MedusaWorkflow.getWorkflow(createUsersWorkflowId)
  const originalRun = registered.run
  const f = fixture("success")
  f.failed.resolve()
  guardDirectStaffCreation()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const req = { scope: f.scope, params: { auth_provider: "cloud" }, filterableFields: { token: "test-invite" }, validatedBody: {}, auth_context: { auth_identity_id: "auth_pending", user_metadata: { email: "pending@example.com" } } }
    const handler = creator === "invite" ? acceptInvite : creator === "provider" ? providerUser : cloudUser
    const res = response()
    const completed = handler(req as never, res as never).then(() => true)
    const settled = await Promise.race([completed, new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 1000) })])
    expect(settled).toBe(true)
    expect(res.statusCode).toBe(200)
    expect(f.metadata.get("auth_pending")?.user_id).toBe("user_pending")
  } finally {
    clearTimeout(timer)
    registered.run = originalRun
  }
})
