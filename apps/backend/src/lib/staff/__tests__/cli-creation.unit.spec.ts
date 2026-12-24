import { setFixtureStaffRole, assignFixtureStaffRole } from "./role-fixture"
import { createUsersWorkflowId } from "@medusajs/core-flows"
import { MedusaWorkflow } from "@medusajs/framework/workflows-sdk"
import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { POST as changeRole } from "../../../api/admin/staff/roles/[userId]/route"
import { DELETE as deleteUser, POST as updateUser } from "../../../api/admin/users/[id]/route"
import { POST as acceptInvite } from "../../../api/admin/invites/accept/route"
import { POST as providerUser } from "../../../api/auth/[auth_provider]/user/route"
import { POST as cloudUser } from "../../../api/cloud/auth/users/route"
import { guardDirectStaffCreation } from "../account-creation"
import assignStaffRole from "../../../scripts/assign-staff-role"
import { composedAccessSnapshot } from "./access-snapshot-fixture"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function fixture(fail = true) {
  const live = new Set(["user_owner"])
  const roles = new Map([["user_owner", "owner"]])
  const bound = new Set(["user_owner"])
  const status = new Map<string, string>()
  const identities = new Map<string, Record<string, unknown>>([["auth_owner", { user_id: "user_owner" }]])
  let created = 0
  const releasing = deferred()
  const finishRelease = deferred()
  const compensated = deferred()
  let pause: (() => Promise<void>) | undefined
  const mutate = async (action: () => void) => {
    const pending = pause
    pause = undefined
    if (pending) await pending()
    action()
  }
  let queue = Promise.resolve()
  const emit = jest.fn(async () => undefined)
  const releaseGroupedEvents = jest.fn(async () => { releasing.resolve(); await finishRelease.promise; if (fail) throw new Error("event release failure") })
  const scope = createMedusaContainer()
  scope.register({
    [Modules.LOCKING]: { resolve: () => ({ execute: (_key: string, action: () => Promise<unknown>) => {
      const result = queue.then(action)
      queue = result.then(() => undefined, () => undefined)
      return result
    } }) },
    [Modules.USER]: { resolve: () => ({
      createUsers: async () => {
        const id = ++created === 1 ? "user_pending" : `user_pending_${created}`
        live.add(id)
        return [{ id }]
      },
      validateInviteToken: async (token: string) => ({ id: `invite_${token}`, email: `${token}@example.com` }),
      softDeleteInvites: async () => undefined,
      restoreInvites: async () => undefined,
      deleteUsers: async (ids: string[]) => { for (const id of ids) live.delete(id); compensated.resolve() },
      listUsers: async (f: { id?: string | string[] }) => [...live].filter((id) => !f.id || (Array.isArray(f.id) ? f.id.includes(id) : id === f.id)).map((id) => ({ id, email: `${id}@example.com`, metadata: { status: status.get(id) } })),
      updateUsers: async (rows: Array<{ id: string; metadata: { status: string } }>) => { await mutate(() => { for (const row of rows) status.set(row.id, row.metadata.status) }); return rows },
      softDeleteUsers: async (ids: string[]) => { await mutate(() => { for (const id of ids) live.delete(id) }) },
      restoreUsers: async (ids: string[]) => { for (const id of ids) live.add(id) },
    }) },
    [Modules.AUTH]: { resolve: () => ({
      listAuthIdentities: async (f: { id?: string[]; app_metadata?: { user_id: string } }) => f.app_metadata
        ? bound.has(f.app_metadata.user_id) ? [{ id: "auth_bound" }] : []
        : [...identities].filter(([id]) => !f.id || f.id.includes(id)).map(([id, app_metadata]) => ({ id, app_metadata: { ...app_metadata } })),
      retrieveAuthIdentity: async (id: string) => ({ id, app_metadata: { ...identities.get(id) } }),
      updateAuthIdentities: async (row: { id: string; app_metadata: Record<string, unknown> }) => {
        const before = identities.get(row.id)?.user_id
        if (typeof before === "string") bound.delete(before)
        identities.set(row.id, { ...row.app_metadata })
        const after = row.app_metadata.user_id
        if (typeof after === "string") bound.add(after)
      },
      deleteAuthIdentities: async (ids: string[]) => {
        for (const id of ids) {
          const userId = identities.get(id)?.user_id
          if (typeof userId === "string") bound.delete(userId)
          identities.delete(id)
        }
      },
      createAuthIdentities: async (rows: Array<{ id: string; app_metadata: Record<string, unknown> }>) => {
        for (const row of rows) {
          identities.set(row.id, { ...row.app_metadata })
          if (typeof row.app_metadata.user_id === "string") bound.add(row.app_metadata.user_id)
        }
      },
    }) },
    staff: { resolve: () => ({
      setStaffRole: (userId: string, role: string | null, actorId: string | null) => setFixtureStaffRole(scope, userId, role, actorId),
      assignStaffRole: (userId: string, role: string | null, actor: { id: string; type: "user" | "api-key" }) => assignFixtureStaffRole(scope, userId, role, actor),
      markRoleAlertDelivered: async () => undefined,
      pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async (f: { user_id?: string; role?: string }) => [...roles].filter(([id, role]) => (!f.user_id || f.user_id === id) && (!f.role || f.role === role)).map(([user_id, role]) => ({ id: `assignment_${user_id}`, user_id, role })),
      createStaffRoleAssignments: async (row: { user_id: string; role: string }) => { roles.set(row.user_id, row.role) },
      updateStaffRoleAssignments: async (row: { id: string; role: string }) => { await mutate(() => roles.set(row.id.replace("assignment_", ""), row.role)) },
      deleteStaffRoleAssignments: async (id: string) => { await mutate(() => { roles.delete(id.replace("assignment_", "")) }) },
      createStaffAuditEntries: async () => ({ id: "audit_test" }),
    }) },
    [ContainerRegistrationKeys.LINK]: { resolve: () => ({ getLinkModule: () => undefined, delete: async () => undefined, restore: async () => undefined, dismiss: async () => undefined }) },
    [ContainerRegistrationKeys.QUERY]: { resolve: () => ({ graph: async (query: { entity: string; filters?: { app_metadata?: { user_id: string } } }) => ({
      data: query.entity !== "auth_identity" ? [] : query.filters?.app_metadata
        ? [...identities].filter(([, value]) => value.user_id === query.filters?.app_metadata?.user_id).map(([id, app_metadata]) => ({ id, app_metadata: { ...app_metadata } }))
        : [{ provider_identities: [{ provider: "cloud" }] }],
    }) }) },
    [ContainerRegistrationKeys.REMOTE_QUERY]: { resolve: () => async () => [] },
    [Modules.EVENT_BUS]: { resolve: () => ({
      emit,
      clearGroupedEvents: async () => undefined,
      releaseGroupedEvents,
    }) },
    [ContainerRegistrationKeys.LOGGER]: { resolve: () => ({ error: () => undefined, warn: () => undefined }) },
  })
  const registered = MedusaWorkflow.getWorkflow(createUsersWorkflowId)
  // The engine and native CLI use this registered run method, rather than the route's contextual runner.
  const creation = (slot?: number) => registered.run({ container: scope, input: { users: [{ email: slot ? `pending${slot}@example.com` : "pending@example.com" }] } }).then((outcome: { result: Array<{ id: string }> }) => {
    bound.add(outcome.result[0].id)
    identities.set(`auth_cli_${outcome.result[0].id}`, { user_id: outcome.result[0].id })
    return outcome
  })
  const pauseMutation = () => {
    const entered = deferred()
    const resume = deferred()
    pause = async () => { entered.resolve(); await resume.promise }
    return { entered, resume }
  }
  return { scope, live, roles, bound, status, releasing, finishRelease, compensated, creation, pauseMutation, emit, releaseGroupedEvents }
}

const originalRun = MedusaWorkflow.getWorkflow(createUsersWorkflowId).run
beforeEach(() => guardDirectStaffCreation())
afterEach(() => { MedusaWorkflow.getWorkflow(createUsersWorkflowId).run = originalRun; jest.restoreAllMocks() })

const exits = ["delete", "deactivate", "route-demote", "route-remove", "script-demote", "script-remove"] as const
function exitOwner(f: ReturnType<typeof fixture>, path: typeof exits[number]) {
  const res = { locals: {}, status: () => res, json: () => undefined }
  const req = { scope: f.scope, params: { id: "user_owner", userId: "user_owner" }, auth_context: { actor_type: "user", actor_id: "user_operator" }, queryConfig: { fields: ["id"] } }
  if (path === "delete") return deleteUser(req as never, res as never)
  if (path === "deactivate") return updateUser({ ...req, validatedBody: { metadata: { status: "DEACTIVATED" } } } as never, res as never)
  const role = path.endsWith("remove") ? null : "support"
  return path.startsWith("script")
    ? assignStaffRole({ container: f.scope, args: ["--email=user_owner@example.com", `--role=${role ?? "none"}`] } as never)
    : changeRole({ ...req, body: { role } } as never, res as never)
}

it.each(exits)("settles direct creation compensation before CLI binding and a %s handoff", async (path) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture()
  const creation = Promise.allSettled([f.creation()])
  await f.releasing.promise
  await new Promise<void>((resolve) => setImmediate(resolve))
  const boundBeforeReleaseSettled = f.bound.has("user_pending")
  f.roles.set("user_pending", "owner")
  const mutation = Promise.allSettled([exitOwner(f, path)])
  f.finishRelease.resolve()
  await f.compensated.promise
  const outcome = await creation
  const results = await mutation
  expect(boundBeforeReleaseSettled).toBe(false)
  expect(outcome[0]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: "event release failure" }) })
  expect(results[0]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/Keep at least one owner/) }) })
  expect([...f.live]).toEqual(["user_owner"])
  expect(f.roles.get("user_owner")).toBe("owner")
  expect(f.status.has("user_owner")).toBe(false)
})

it("returns the native workflow outcome only after event release succeeds", async () => {
  const f = fixture(false)
  const creation = f.creation()
  await f.releasing.promise
  await new Promise<void>((resolve) => setImmediate(resolve))
  const boundBeforeReleaseSettled = f.bound.has("user_pending")
  f.finishRelease.resolve()
  const outcome = await creation
  expect(boundBeforeReleaseSettled).toBe(false)
  expect(outcome.result).toEqual([{ id: "user_pending" }])
  expect(f.bound.has("user_pending")).toBe(true)
})


it.each(exits)("keeps direct creation behind an in-flight %s owner exit", async (path) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture(false)
  f.live.add("user_second")
  f.bound.add("user_second")
  f.roles.set("user_second", "owner")
  f.finishRelease.resolve()
  const paused = f.pauseMutation()
  const mutation = exitOwner(f, path)
  await paused.entered.promise
  const creation = f.creation()
  await new Promise<void>((resolve) => setImmediate(resolve))
  const createdBeforeExitSettled = f.live.has("user_pending")
  paused.resume.resolve()
  await Promise.all([mutation, creation])
  expect(createdBeforeExitSettled).toBe(false)
  expect(f.roles.get("user_second")).toBe("owner")
  expect(f.live.has("user_second")).toBe(true)
  expect(f.bound.has("user_pending")).toBe(true)
})

it("installs the engine guard once when workflow resources load without HTTP routes", () => {
  const registered = MedusaWorkflow.getWorkflow(createUsersWorkflowId)
  registered.run = originalRun
  require("../../../workflows/hooks/staff-account-creation")
  const installed = registered.run
  expect(installed).not.toBe(originalRun)
  guardDirectStaffCreation()
  expect(registered.run).toBe(installed)
})


it.each([true, false])("preserves throwOnError=%s for a failed direct creation step", async (throwOnError) => {
  const f = fixture(false)
  f.emit.mockRejectedValueOnce(new Error("creation event failure"))
  const registered = MedusaWorkflow.getWorkflow(createUsersWorkflowId)
  const creation = registered.run({ container: f.scope, input: { users: [{ email: "pending@example.com" }] }, throwOnError })
  if (throwOnError) {
    await expect(creation).rejects.toMatchObject({ message: "creation event failure" })
  } else {
    const outcome = await creation
    expect(outcome.errors[0].error.message).toBe("creation event failure")
    expect(outcome.transaction.getState()).toBe("reverted")
  }
  expect([...f.live]).toEqual(["user_owner"])
  expect(f.releaseGroupedEvents).not.toHaveBeenCalled()
})

it("fails closed when a direct caller omits the application container", async () => {
  await expect(MedusaWorkflow.getWorkflow(createUsersWorkflowId).run({ input: { users: [] } })).rejects.toThrow(/application container/)
})

const creators = ["cli", "invite", "provider", "cloud"] as const
function createAccount(f: ReturnType<typeof fixture>, path: typeof creators[number], slot: number) {
  if (path === "cli") return f.creation(slot)
  const res = { statusCode: 200, status: (code: number) => { res.statusCode = code; return res }, json: () => undefined }
  const req = { scope: f.scope, params: { auth_provider: "cloud" }, filterableFields: { token: `test-invite-${slot}` }, validatedBody: {}, auth_context: { auth_identity_id: `auth_pending_${slot}`, user_metadata: { email: `pending${slot}@example.com` } } }
  const handler = path === "invite" ? acceptInvite : path === "provider" ? providerUser : cloudUser
  return handler(req as never, res as never).then(() => res.statusCode)
}

it.each([true, false].flatMap((fail) => creators.flatMap((first) => creators.map((second) => [fail, first, second] as const))))("settles failure=%s for real %s creation before real %s creation", async (fail, first, second) => {
  const f = fixture(fail)
  let releases = 0
  f.releaseGroupedEvents.mockImplementation(async () => {
    if (++releases === 1) {
      f.releasing.resolve()
      await f.finishRelease.promise
      if (fail) throw new Error("event release failure")
    }
  })
  const one = Promise.allSettled([createAccount(f, first, 1)])
  await f.releasing.promise
  const two = Promise.allSettled([createAccount(f, second, 2)])
  await new Promise<void>((resolve) => setImmediate(resolve))
  const createdBeforeFirstSettled = f.live.has("user_pending_2")
  f.finishRelease.resolve()
  const [firstResult] = await one
  const [secondResult] = await two
  expect(createdBeforeFirstSettled).toBe(false)
  expect(firstResult.status).toBe(fail && first !== "invite" ? "rejected" : "fulfilled")
  if (first === "invite") expect(firstResult).toMatchObject({ status: "fulfilled", value: fail ? 401 : 200 })
  expect(secondResult.status).toBe("fulfilled")
  if (second !== "cli") expect(secondResult).toMatchObject({ value: 200 })
  expect(f.live.has("user_pending")).toBe(!fail)
  expect(f.bound.has("user_pending")).toBe(!fail)
  expect(f.live.has("user_pending_2")).toBe(true)
  expect(f.bound.has("user_pending_2")).toBe(true)
  expect(f.roles.get("user_owner")).toBe("owner")
  expect(releases).toBe(2)
})

it.each(exits)("allows a settled CLI account to replace the owner before %s", async (path) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture(false)
  f.finishRelease.resolve()
  await f.creation()
  const res = { locals: {}, json: () => undefined }
  await changeRole({ scope: f.scope, params: { userId: "user_pending" }, body: { role: "owner" }, auth_context: { actor_type: "user", actor_id: "user_owner" } } as never, res as never)
  await exitOwner(f, path)
  expect(f.live.has("user_pending")).toBe(true)
  expect(f.bound.has("user_pending")).toBe(true)
  expect(f.roles.get("user_pending")).toBe("owner")
  if (path === "delete") {
    expect(f.live.has("user_owner")).toBe(false)
    expect(f.bound.has("user_owner")).toBe(false)
  }
})
