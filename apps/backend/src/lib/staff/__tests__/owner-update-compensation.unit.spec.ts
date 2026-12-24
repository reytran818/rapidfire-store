import { setFixtureStaffRole, assignFixtureStaffRole } from "./role-fixture"
import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { POST as updateUser, DELETE as deleteUser } from "../../../api/admin/users/[id]/route"
import { POST as changeRole } from "../../../api/admin/staff/roles/[userId]/route"
import assignStaffRole from "../../../scripts/assign-staff-role"
import { composedAccessSnapshot } from "./access-snapshot-fixture"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

afterEach(() => jest.restoreAllMocks())

it.each(["delete", "deactivate", "route-demote", "route-remove", "script-demote", "script-remove"])("holds reactivation event compensation before a %s handoff", async (path) => {
  jest.spyOn(console, "log").mockImplementation(() => undefined)
  const roles = new Map([["user_a", "owner"], ["user_b", "owner"]])
  const status = new Map([["user_b", "DEACTIVATED"]])
  const releasing = deferred()
  const releaseEvents = deferred()
  const reverted = deferred()
  let queue = Promise.resolve()
  const users = () => ["user_a", "user_b"].map((id) => ({ id, email: `${id}@example.com`, metadata: { status: status.get(id) } }))
  const scope = createMedusaContainer()
  scope.register({
    [Modules.USER]: { resolve: () => ({
      listUsers: async (filter: { id?: string | string[] }) => users().filter((u) => !filter.id || (Array.isArray(filter.id) ? filter.id.includes(u.id) : u.id === filter.id)),
      updateUsers: async (rows: Array<{ id: string; metadata: { status?: string } }>) => {
        for (const row of rows) {
          if (row.metadata.status) status.set(row.id, row.metadata.status)
          if (row.id === "user_b" && row.metadata.status === "DEACTIVATED") reverted.resolve()
        }
        return users().filter((u) => rows.some((row) => row.id === u.id))
      },
    }) },
    [Modules.AUTH]: { resolve: () => ({ listAuthIdentities: async () => [{ id: "auth_bound" }] }) },
    [Modules.LOCKING]: { resolve: () => ({ execute: (_key: string, action: () => Promise<unknown>) => {
      const result = queue.then(action)
      queue = result.then(() => undefined, () => undefined)
      return result
    } }) },
    staff: { resolve: () => ({
      setStaffRole: (userId: string, role: string | null, actorId: string | null) => setFixtureStaffRole(scope, userId, role, actorId),
      assignStaffRole: (userId: string, role: string | null, actor: { id: string; type: "user" | "api-key" }) => assignFixtureStaffRole(scope, userId, role, actor),
      markRoleAlertDelivered: async () => undefined,
      pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async (f: { user_id?: string; role?: string }) => [...roles].filter(([id, role]) => (!f.user_id || id === f.user_id) && (!f.role || role === f.role)).map(([user_id, role]) => ({ id: `assignment_${user_id}`, user_id, role })),
      updateStaffRoleAssignments: async (row: { id: string; role: string }) => { roles.set(row.id.replace("assignment_", ""), row.role) },
      deleteStaffRoleAssignments: async (id: string) => { roles.delete(id.replace("assignment_", "")) },
      createStaffAuditEntries: async () => ({ id: "audit_test" }),
    }) },
    [ContainerRegistrationKeys.REMOTE_QUERY]: { resolve: () => async () => [users()[1]] },
    [Modules.EVENT_BUS]: { resolve: () => ({
      emit: async () => undefined,
      releaseGroupedEvents: async () => { releasing.resolve(); await releaseEvents.promise; throw new Error("event release failure") },
      clearGroupedEvents: async () => undefined,
    }) },
    [ContainerRegistrationKeys.LOGGER]: { resolve: () => ({ error: () => undefined, warn: () => undefined }) },
  })
  const res = { locals: {}, status: () => res, json: () => undefined }
  const activation = updateUser({ scope, params: { id: "user_b" }, validatedBody: { metadata: { status: "ACTIVE" } }, queryConfig: { fields: ["id", "metadata"] } } as never, res as never)
  const activationResult = Promise.allSettled([activation])
  await releasing.promise
  const role = path.endsWith("remove") ? null : "support"
  const req = { scope, params: { id: "user_a" }, auth_context: { actor_type: "user", actor_id: "user_operator" }, queryConfig: { fields: ["id"] } }
  const mutation = path === "delete" ? deleteUser(req as never, res as never)
    : path === "deactivate" ? updateUser({ ...req, validatedBody: { metadata: { status: "DEACTIVATED" } } } as never, res as never)
    : path.startsWith("script")
    ? assignStaffRole({ container: scope, args: ["--email=user_a@example.com", `--role=${role ?? "none"}`] } as never)
    : changeRole({ scope, params: { userId: "user_a" }, body: { role }, auth_context: { actor_type: "user", actor_id: "user_a" } } as never, res as never)
  const result = Promise.allSettled([mutation])
  await new Promise<void>((resolve) => setImmediate(resolve))
  const retainedDuringFinalization = roles.get("user_a") === "owner"
  releaseEvents.resolve()
  await reverted.promise
  await activationResult
  expect(retainedDuringFinalization).toBe(true)
  expect((await result)[0]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringMatching(/Keep at least one owner/) }) })
  expect(roles.get("user_a")).toBe("owner")
  expect(status.has("user_a")).toBe(false)
  expect(status.get("user_b")).toBe("DEACTIVATED")
})
