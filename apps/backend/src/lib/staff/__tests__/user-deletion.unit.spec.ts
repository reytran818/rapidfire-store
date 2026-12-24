import { setFixtureStaffRole, assignFixtureStaffRole } from "./role-fixture"
import { EventEmitter } from "node:events"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { staffGate } from "../gate"
import { POST as coreAcceptInvite } from "@medusajs/medusa/api/admin/invites/accept/route"
import { POST as coreProviderUser } from "@medusajs/medusa/api/auth/[auth_provider]/user/route"
import { POST as coreCloudUser } from "@medusajs/medusa/api/cloud/auth/users/route"
import { POST as failWorkflowStep } from "@medusajs/medusa/api/admin/workflows-executions/[workflow_id]/steps/failure/route"
import { POST as succeedWorkflowStep } from "@medusajs/medusa/api/admin/workflows-executions/[workflow_id]/steps/success/route"
import { POST as runWorkflow } from "@medusajs/medusa/api/admin/workflows-executions/[workflow_id]/run/route"
import { ROLE_LOCK_KEY } from "../owners"
import { DELETE } from "../../../api/admin/users/[id]/route"
import assignStaffRole from "../../../scripts/assign-staff-role"
import * as userRoute from "../../../api/admin/users/[id]/route"
import { POST as coreUpdateUser } from "@medusajs/medusa/api/admin/users/[id]/route"
import { POST as changeRole } from "../../../api/admin/staff/roles/[userId]/route"
import { composedAccessSnapshot } from "./access-snapshot-fixture"

jest.mock("@medusajs/core-flows", () => ({
  removeUserAccountWorkflow: (scope: { live: Set<string>; mutate: (action: () => void) => Promise<void> }) => ({
    run: async ({ input }: { input: { userId: string } }) => {
      await scope.mutate(() => scope.live.delete(input.userId))
      return { result: input.userId }
    },
  }),
  acceptInviteWorkflow: (scope: { createAccount: () => Promise<unknown> }) => ({ run: async () => ({ result: [await scope.createAccount()] }) }),
  createUserAccountWorkflow: (scope: { createAccount: () => Promise<unknown> }) => ({ run: async () => ({ result: await scope.createAccount() }) }),
  updateUsersWorkflow: (scope: { statuses: Map<string, string>; mutate: (action: () => void) => Promise<void> }) => ({
    run: async ({ input }: { input: { updates: Array<{ id: string; metadata?: { status?: string } | null }> } }) => {
      await scope.mutate(() => {
        for (const row of input.updates) {
          if (row.metadata?.status) scope.statuses.set(row.id, row.metadata.status)
        }
      })
      return { result: [] }
    },
  }),
}))

function fixture() {
  const live = new Set(["user_a", "user_b"])
  const bound = new Set(["user_a", "user_b"])
  const roles = new Map([["user_a", "owner"], ["user_b", "owner"]])
  const statuses = new Map<string, string>()
  let created = 0
  let creation: (() => Promise<void>) | undefined
  let pause: (() => Promise<void>) | undefined
  const mutate = async (action: () => void) => {
    const pending = pause
    pause = undefined
    if (pending) await pending()
    action()
  }
  let queue = Promise.resolve()
  const keys: string[] = []
  const service = {
    listStaffApiKeyRoles: async () => [],
    setStaffRole: (userId: string, role: string | null, actorId: string | null) => setFixtureStaffRole(scope, userId, role, actorId),
    assignStaffRole: (userId: string, role: string | null, actor: { id: string; type: "user" | "api-key" }) => assignFixtureStaffRole(scope, userId, role, actor),
    markRoleAlertDelivered: async () => undefined,
    pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async (f: { user_id?: string; role?: string }) => [...roles].filter(([id, role]) => (!f.user_id || id === f.user_id) && (!f.role || role === f.role)).map(([user_id, role]) => ({ id: `assignment_${user_id}`, user_id, role })),
    updateStaffRoleAssignments: jest.fn(async (row: { id: string; role: string }) => {
      await mutate(() => roles.set(row.id.replace("assignment_", ""), row.role))
    }),
    deleteStaffRoleAssignments: async (id: string) => { await mutate(() => roles.delete(id.replace("assignment_", ""))) },
    createStaffRoleAssignments: async (row: { user_id: string; role: string }) => { await mutate(() => roles.set(row.user_id, row.role)) },
    createStaffAuditEntries: async () => ({ id: "audit_script" }),
  }
  const scope = {
    live,
    statuses,
    mutate,
    createAccount: async () => {
      const userId = ++created === 1 ? "user_pending" : `user_pending_${created}`
      live.add(userId)
      bound.add(userId)
      const pending = creation
      creation = undefined
      try {
        if (pending) await pending()
        return { id: userId }
      } catch (error) {
        // Core create-users compensation deletes the new user when a later step fails.
        live.delete(userId)
        bound.delete(userId)
        throw error
      }
    },
    resolve: (key: string) => {
      if (key === "user") return { validateInviteToken: async () => ({ id: "invite_pending", email: "pending@example.com", metadata: null }), listUsers: async (f: { id?: string | string[] }, config: { select: string[] }) => [...live].filter((id) => !f.id || (Array.isArray(f.id) ? f.id.includes(id) : f.id === id)).map((id) => ({ id, email: `${id}@example.com`, ...(config.select.includes("metadata") ? { metadata: { status: statuses.get(id) } } : {}) })) }
      if (key === "auth") return { listAuthIdentities: async (f: { app_metadata: { user_id: string } }) => bound.has(f.app_metadata.user_id) ? [{ id: "auth_bound", app_metadata: { user_id: f.app_metadata.user_id } }] : [] }
      if (key === "query") return { graph: async (q: { entity: string }) => ({ data: q.entity === "auth_identity" ? [{ provider_identities: [{ provider: "cloud" }] }] : [] }) }
      if (key === "event_bus") return { releaseGroupedEvents: async () => undefined, clearGroupedEvents: async () => undefined }
      if (key === "workflows") return { setStepFailure: async () => { live.delete("user_b") }, setStepSuccess: async () => { live.delete("user_b") }, run: async (id: string) => {
        if (id === "update-users-workflow") statuses.set("user_b", "DEACTIVATED")
        else live.delete("user_b")
        return { acknowledgement: true }
      } }
      if (key === "logger") return { error: () => undefined, warn: () => undefined }
      if (key === "staff") return service
      if (key === "remoteQuery") return async () => [...live].map((id) => ({ id, metadata: { status: statuses.get(id) } }))
      if (key === "locking") return {
        execute: (lock: string, action: () => Promise<unknown>) => {
          keys.push(lock)
          const run = queue.then(action)
          queue = run.then(() => undefined, () => undefined)
          return run
        },
      }
      throw new Error(`Unexpected service ${key}`)
    },
  }
  const call = (actor: string, target: string) => DELETE(
    { params: { id: target }, scope, auth_context: { actor_id: actor, actor_type: "user" } } as never,
    response() as never
  )
  const update = (target: string, body: Record<string, unknown>) => {
    // Before the override exists, the installed core handler is the actual POST path.
    const handler = (userRoute as { POST?: typeof coreUpdateUser }).POST ?? coreUpdateUser
    return handler({ params: { id: target }, scope, validatedBody: body, queryConfig: { fields: ["id", "metadata"] } } as never, response() as never)
  }
  const routeRole = (target: string, role: string | null) => changeRole(
    { params: { userId: target }, scope, body: { role }, auth_context: { actor_id: "user_operator", actor_type: "user" } } as never,
    response() as never
  )
  const scriptRole = (target: string, role: string | null) => assignStaffRole({ container: scope, args: [`--email=${target}@example.com`, `--role=${role ?? "none"}`] } as never)
  const pauseMutation = () => {
    let resume!: () => void
    let entered!: () => void
    const started = new Promise<void>((resolve) => { entered = resolve })
    const released = new Promise<void>((resolve) => { resume = resolve })
    pause = async () => { entered(); await released }
    return { started, resume }
  }
  const pauseCreation = (fail: boolean) => {
    let resume!: () => void
    let entered!: () => void
    const started = new Promise<void>((resolve) => { entered = resolve })
    const released = new Promise<void>((resolve) => { resume = resolve })
    creation = async () => { entered(); await released; if (fail) throw new Error("late acceptance failure") }
    return { started, resume }
  }
  return { live, bound, roles, statuses, keys, call, update, routeRole, scriptRole, pauseMutation, pauseCreation, scope, service }
}

function response() {
  const res = Object.assign(new EventEmitter(), { locals: {}, statusCode: 200, writableFinished: true, status: (status: number) => { res.statusCode = status; return res }, end: () => { res.emit("finish") }, json: (_body: unknown) => res.end() })
  return res
}

afterEach(() => jest.restoreAllMocks())

it("serializes two owners deleting each other and keeps one live owner", async () => {
  const f = fixture()
  const result = await Promise.allSettled([f.call("user_a", "user_b"), f.call("user_b", "user_a")])
  expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1)
  expect(f.live.size).toBe(1)
  expect(f.keys).toEqual([ROLE_LOCK_KEY, ROLE_LOCK_KEY])
})

it("does not count orphan assignments when deleting the last live owner", async () => {
  const f = fixture()
  f.live.delete("user_b")
  await expect(f.call("user_integration", "user_a")).rejects.toThrow(/Keep at least one owner/)
  expect(f.live.has("user_a")).toBe(true)
})

it("keeps Medusa's self-deletion prohibition", async () => {
  const f = fixture()
  await expect(f.call("user_a", "user_a")).rejects.toThrow(/cannot delete itself/)
  expect(f.live.size).toBe(2)
})

it("allows removal of a non-owner without another owner", async () => {
  const f = fixture()
  f.roles.set("user_b", "support")
  await f.call("user_a", "user_b")
  expect([...f.live]).toEqual(["user_a"])
})

it("serializes script demotion against HTTP deletion and keeps one live owner", async () => {
  const f = fixture()
  let resume!: () => void
  let counted!: () => void
  const paused = new Promise<void>((resolve) => { counted = resolve })
  const released = new Promise<void>((resolve) => { resume = resolve })
  f.service.updateStaffRoleAssignments.mockImplementationOnce(async (row) => {
    counted()
    await released
    f.roles.set(row.id.replace("assignment_", ""), row.role)
  })
  const log = jest.spyOn(console, "log").mockImplementation(() => undefined)
  try {
    const demotion = assignStaffRole({ container: f.scope, args: ["--email=user_a@example.com", "--role=support"] } as never)
    await paused
    const deletion = f.call("user_a", "user_b")
    // Let an unlocked deletion reach its workflow while the script is paused after counting owners.
    await new Promise<void>((resolve) => setImmediate(resolve))
    resume()
    const results = await Promise.allSettled([demotion, deletion])
    expect(results[0].status).toBe("fulfilled")
    expect(results[1]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/Keep at least one owner/) }) })
    expect([...f.live].filter((id) => f.roles.get(id) === "owner")).toEqual(["user_b"])
    expect(f.keys).toEqual([ROLE_LOCK_KEY, ROLE_LOCK_KEY])
  } finally {
    resume()
    log.mockRestore()
  }
})

it("does not let the script count an orphan assignment as another owner", async () => {
  const f = fixture()
  f.live.delete("user_b")
  await expect(assignStaffRole({ container: f.scope, args: ["--email=user_a@example.com", "--role=support"] } as never)).rejects.toThrow(/Keep at least one owner/)
  expect(f.roles.get("user_a")).toBe("owner")
})

it("does not let the script count a deactivated account as another live owner", async () => {
  const f = fixture()
  f.statuses.set("user_b", "DEACTIVATED")
  await expect(assignStaffRole({ container: f.scope, args: ["--email=user_a@example.com", "--role=support"] } as never)).rejects.toThrow(/Keep at least one owner/)
  expect(f.roles.get("user_a")).toBe("owner")
})

it("does not allow deleting the last active owner when the other owner is deactivated", async () => {
  const f = fixture()
  f.statuses.set("user_b", "DEACTIVATED")
  await expect(f.call("user_integration", "user_a")).rejects.toThrow(/Keep at least one owner/)
  expect(f.live.has("user_a")).toBe(true)
})

it("refuses deactivation of the sole live owner through the actual user POST path", async () => {
  const f = fixture()
  f.live.delete("user_b")
  await expect(f.update("user_a", { metadata: { status: "DEACTIVATED" } })).rejects.toThrow(/Keep at least one owner/)
  expect(f.statuses.get("user_a")).toBeUndefined()
})

it.each([{ metadata: { status: "DEACTIVATED" } }, { metadata: { status: "ACTIVE" } }, { metadata: { marker: true } }, { metadata: null }, { avatar_url: null }])("serializes the complete user update for %j", async (body) => {
  const f = fixture()
  const paused = f.pauseMutation()
  const update = f.update("user_a", body)
  await paused.started
  const deletion = f.call("user_operator", "user_b")
  await new Promise<void>((resolve) => setImmediate(resolve))
  const remainedLiveDuringUpdate = f.live.has("user_b")
  paused.resume()
  await Promise.allSettled([update, deletion])
  expect(remainedLiveDuringUpdate).toBe(true)
  expect(f.keys).toEqual([ROLE_LOCK_KEY, ROLE_LOCK_KEY])
})

const exits = ["delete", "route-demote", "route-remove", "script-demote", "script-remove", "deactivate"] as const
type Exit = typeof exits[number]
function exit(f: ReturnType<typeof fixture>, path: Exit, target: string) {
  if (path === "delete") return f.call("user_operator", target)
  if (path === "deactivate") return f.update(target, { metadata: { status: "DEACTIVATED" } })
  if (path === "route-demote" || path === "route-remove") return f.routeRole(target, path === "route-demote" ? "support" : null)
  return f.scriptRole(target, path === "script-demote" ? "support" : null)
}

it.each(exits.flatMap((path) => ["deleted", "deactivated"].map((other) => [path, other] as const)))("refuses %s when the other owner is %s", async (path, other) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture()
  if (other === "deleted") f.live.delete("user_b")
  else f.statuses.set("user_b", "DEACTIVATED")
  await expect(exit(f, path, "user_a")).rejects.toThrow(/Keep at least one owner/)
  expect(f.live.has("user_a")).toBe(true)
  expect(f.roles.get("user_a")).toBe("owner")
  expect(f.statuses.get("user_a")).toBeUndefined()
})

it.each(exits.flatMap((first) => exits.map((second) => [first, second] as const)))("keeps a live owner when %s races %s after its owner check", async (first, second) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture()
  const paused = f.pauseMutation()
  const one = exit(f, first, "user_a")
  await paused.started
  const two = exit(f, second, "user_b")
  await new Promise<void>((resolve) => setImmediate(resolve))
  paused.resume()
  const results = await Promise.allSettled([one, two])
  expect(results[0].status).toBe("fulfilled")
  expect(results[1]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/Keep at least one owner/) }) })
  expect([...f.live].filter((id) => f.roles.get(id) === "owner" && f.statuses.get(id) !== "DEACTIVATED")).toEqual(["user_b"])
  expect(f.keys).toEqual([ROLE_LOCK_KEY, ROLE_LOCK_KEY])
})

// Exercise the installed route until its local override exists, so the regression is red before the fix.
function creationHandler<T>(path: string, core: T): T {
  const file = join(process.cwd(), "src/api", path, "route.ts")
  return existsSync(file) ? (require(file) as { POST: T }).POST : core
}
const creators = ["invite", "provider", "cloud"] as const
function createAccount(f: ReturnType<typeof fixture>, path: typeof creators[number], identity = "auth_pending") {
  const handler = path === "invite" ? creationHandler("admin/invites/accept", coreAcceptInvite)
    : path === "provider" ? creationHandler("auth/[auth_provider]/user", coreProviderUser)
      : creationHandler("cloud/auth/users", coreCloudUser)
  return handler({ scope: f.scope, params: { auth_provider: "cloud" }, filterableFields: { token: "test-invite" }, validatedBody: {}, auth_context: { auth_identity_id: identity, user_metadata: { email: "pending@example.com" } } } as never, response() as never)
}

it.each(creators.flatMap((creator) => exits.map((path) => [creator, path] as const)))("holds %s rollback through a race with %s", async (creator, path) => {
  const f = fixture()
  f.live.delete("user_b")
  const paused = f.pauseCreation(true)
  const acceptance = createAccount(f, creator).catch(() => undefined)
  await paused.started
  // A stale assignment still must not make a pending user a safe replacement owner.
  f.roles.set("user_pending", "owner")
  const mutation = exit(f, path, "user_a")
  const result = Promise.allSettled([mutation])
  await new Promise<void>((resolve) => setImmediate(resolve))
  const remainedOwner = f.live.has("user_a") && f.roles.get("user_a") === "owner" && f.statuses.get("user_a") !== "DEACTIVATED"
  paused.resume()
  await acceptance
  expect(remainedOwner).toBe(true)
  expect((await result)[0]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/Keep at least one owner/) }) })
  expect(f.live.has("user_pending")).toBe(false)
})

it.each(creators.flatMap((creator) => ["route", "script"].flatMap((grant) => exits.map((path) => [creator, grant, path] as const))))("rechecks a %s target after rollback before a %s grant and %s handoff", async (creator, grant, path) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture()
  f.live.delete("user_b")
  const paused = f.pauseCreation(true)
  const acceptance = createAccount(f, creator).catch(() => undefined)
  await paused.started
  const assignment = grant === "route" ? f.routeRole("user_pending", "owner") : f.scriptRole("user_pending", "owner")
  const handoff = assignment.then(() => exit(f, path, "user_a"))
  const result = Promise.allSettled([handoff])
  await new Promise<void>((resolve) => setImmediate(resolve))
  paused.resume()
  await acceptance
  expect((await result)[0]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/does not exist/) }) })
  expect(f.roles.get("user_pending")).toBeUndefined()
  expect(f.roles.get("user_a")).toBe("owner")
  expect(f.live.has("user_a")).toBe(true)
  expect(f.statuses.get("user_a")).toBeUndefined()
})

it.each(["route", "script"])("rechecks a %s grant target deleted while waiting for the owner lock", async (grant) => {
  const f = fixture()
  f.roles.set("user_b", "support")
  const paused = f.pauseMutation()
  const removal = f.call("user_operator", "user_b")
  await paused.started
  const assignment = grant === "route" ? f.routeRole("user_b", "owner") : f.scriptRole("user_b", "owner")
  const result = Promise.allSettled([assignment])
  await new Promise<void>((resolve) => setImmediate(resolve))
  paused.resume()
  await removal
  expect((await result)[0]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/does not exist/) }) })
  expect(f.roles.get("user_b")).toBe("support")
})

const runnerMutations = [
  "update-users-workflow/run", "delete-user/run", "remove-user-account/run",
  "accept-invite-workflow/steps/failure", "create-users-workflow/steps/success",
] as const
async function runnerMutation(f: ReturnType<typeof fixture>, endpoint: string) {
  const req = { scope: f.scope, method: "POST", originalUrl: `/admin/workflows-executions/${endpoint}`, params: { workflow_id: endpoint.split("/")[0] }, validatedBody: { input: {}, transaction_id: "test-transaction", step_id: "create-users-step" }, auth_context: { actor_id: "integration", actor_type: "api-key" } }
  const res = response()
  let error: unknown
  await staffGate(req as never, res as never, ((e?: unknown) => { error = e }) as never)
  if (!error) {
    const handler = endpoint.endsWith("steps/failure") ? failWorkflowStep : endpoint.endsWith("steps/success") ? succeedWorkflowStep : runWorkflow
    await handler(req as never, res as never)
  }
  return error
}

it.each(exits.flatMap((path) => runnerMutations.map((endpoint) => [path, endpoint] as const)))("blocks runner %s races against %s", async (path, endpoint) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture()
  const paused = f.pauseMutation()
  const mutation = exit(f, path, "user_a")
  await paused.started
  const error = await runnerMutation(f, endpoint)
  paused.resume()
  await mutation
  expect(error).toMatchObject({ type: "forbidden" })
  expect(f.live.has("user_b")).toBe(true)
  expect(f.statuses.get("user_b")).toBeUndefined()
  expect(f.roles.get("user_b")).toBe("owner")
})

it.each(runnerMutations.flatMap((endpoint) => exits.map((path) => [endpoint, path] as const)))("blocks %s before racing the %s owner exit", async (endpoint, path) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture()
  const error = await runnerMutation(f, endpoint)
  await exit(f, path, "user_a")
  expect(error).toMatchObject({ type: "forbidden" })
  expect(f.live.has("user_b")).toBe(true)
  expect(f.statuses.get("user_b")).toBeUndefined()
  expect(f.roles.get("user_b")).toBe("owner")
})

it.each(exits)("does not count a still-unbound CLI user as a replacement during %s", async (path) => {
  const f = fixture()
  f.bound.delete("user_b")
  await expect(exit(f, path, "user_a")).rejects.toThrow(/Keep at least one owner/)
  expect(f.roles.get("user_a")).toBe("owner")
  expect(f.live.has("user_a")).toBe(true)
  expect(f.statuses.get("user_a")).toBeUndefined()
})

it.each(["route", "script"].flatMap((path) => ["unbound", "deactivated"].map((state) => [path, state])))("refuses a %s owner grant to an account that is %s", async (path, state) => {
  const f = fixture()
  f.roles.set("user_b", "support")
  if (state === "unbound") f.bound.delete("user_b")
  else f.statuses.set("user_b", "DEACTIVATED")
  const grant = path === "route" ? f.routeRole("user_b", "owner") : f.scriptRole("user_b", "owner")
  await expect(grant).rejects.toThrow(/active.*sign in/)
  expect(f.roles.get("user_b")).toBe("support")
})

it.each(exits.flatMap((path) => creators.map((creator) => [path, creator] as const)))("keeps %s creation behind an in-flight %s owner exit", async (path, creator) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture()
  const paused = f.pauseMutation()
  const mutation = exit(f, path, "user_a")
  await paused.started
  const creation = createAccount(f, creator)
  await new Promise<void>((resolve) => setImmediate(resolve))
  const createdBeforeExitFinished = f.live.has("user_pending")
  paused.resume()
  await Promise.all([mutation, creation])
  expect(createdBeforeExitFinished).toBe(false)
  expect(f.live.has("user_pending")).toBe(true)
  expect(f.roles.get("user_b")).toBe("owner")
  expect(f.live.has("user_b")).toBe(true)
})

it.each(creators.flatMap((creator) => ["route", "script"].map((grant) => [creator, grant] as const)))("allows a %s handoff by %s only after successful creation", async (creator, grant) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const f = fixture()
  f.live.delete("user_b")
  const paused = f.pauseCreation(false)
  const creation = createAccount(f, creator)
  await paused.started
  const assignment = grant === "route" ? f.routeRole("user_pending", "owner") : f.scriptRole("user_pending", "owner")
  const handoff = assignment.then(() => exit(f, "route-demote", "user_a"))
  const result = Promise.allSettled([handoff])
  await new Promise<void>((resolve) => setImmediate(resolve))
  const assignedWhilePending = f.roles.has("user_pending")
  paused.resume()
  await creation
  expect((await result)[0].status).toBe("fulfilled")
  expect(assignedWhilePending).toBe(false)
  expect(f.roles.get("user_pending")).toBe("owner")
  expect(f.roles.get("user_a")).toBe("support")
})

it.each(creators.flatMap((first) => creators.map((second) => [first, second] as const)))("serializes %s compensation against %s creation", async (first, second) => {
  const f = fixture()
  const paused = f.pauseCreation(true)
  const one = createAccount(f, first).catch(() => undefined)
  await paused.started
  const two = createAccount(f, second, "auth_second")
  await new Promise<void>((resolve) => setImmediate(resolve))
  const createdBeforeRollbackFinished = f.live.has("user_pending_2")
  paused.resume()
  await Promise.all([one, two])
  expect(createdBeforeRollbackFinished).toBe(false)
  expect(f.live.has("user_pending")).toBe(false)
  expect(f.live.has("user_pending_2")).toBe(true)
})
