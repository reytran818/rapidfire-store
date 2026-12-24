import { EventEmitter } from "node:events"
import UserModuleService from "@medusajs/user/dist/services/user-module"
import { MikroOrmBase } from "@medusajs/framework/utils"
import { staffGate } from "../gate"
import { forgetRole } from "../role-lookup"
import { composedAccessSnapshot } from "./access-snapshot-fixture"

class Repository extends MikroOrmBase {
  constructor(manager: unknown) { super({ manager }) }
  async serialize<T extends object | object[]>(data: unknown): Promise<T> { return data as T }
}

// Preserve native module methods and their real Medusa decorators. Pause only the database transaction.
it.each(["updateUsers", "deleteUsers", "createInvites", "refreshInviteTokens", "deleteInvites"]
  .flatMap((method) => ["demotion", "deletion", "deactivation", "key-integration", "key-accountant", "key-unknown"].map((change) => [method, change])))
("checks native %s after caller %s during a transaction wait", async (method, change) => {
  forgetRole()
  let ready!: () => void
  let resume!: () => void
  const entered = new Promise<void>((resolve) => { ready = resolve })
  const paused = new Promise<void>((resolve) => { resume = resolve })
  let live = true
  let role = "owner"
  let metadata: Record<string, unknown> | null = null
  const manager = {
    execute: async (sql: string) => sql.startsWith("update") ? [] : live ? [{ role, metadata, type: "secret", revoked_at: null }] : [],
    transactional: async (action: (manager: unknown) => Promise<unknown>) => { ready(); await paused; return action(manager) },
  }
  const repository = new Repository(manager)
  const write = jest.fn(async () => [{ id: "target" }])
  const internal = {
    list: async (filters: { id?: string }) => live && filters.id === "caller" ? [{ id: "caller", metadata }] : [],
    listAndCount: async () => [[{ id: "target", email: "target@example.com" }], 1], retrieve: async () => ({ id: "target", email: "target@example.com" }),
    update: async () => repository.transaction(write), create: async () => repository.transaction(write), delete: async () => repository.transaction(write),
  }
  const service = new (UserModuleService as unknown as new (container: object, options: object) => UserModuleService)({
    baseRepository: repository, userService: internal, inviteService: internal,
  }, { jwt_secret: "test-only-invite-signing" })
  const staff = { pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async () => [{ role }], listStaffApiKeyRoles: async () => [{ role }], createStaffAuditEntries: async () => ({ id: "audit_1" }) }
  const scope = { resolve: (key: string) => {
    if (key === "staff") return staff
    if (key === "user") return service
    if (key === "auth") return {}
    if (key === "logger") return { error: jest.fn() }
    throw new Error(`Unexpected service ${key}`)
  } }
  const path = method.includes("Invite") ? "/admin/invites" : "/admin/users/target"
  const res = Object.assign(new EventEmitter(), { locals: {}, statusCode: 200, end: () => undefined })
  let mutation!: Promise<unknown>
  const args = method === "createInvites" ? [{ email: "target@example.com" }] : method === "updateUsers" ? [{ id: "target", first_name: "Test" }] : ["target"]
  const next = (error?: unknown) => {
    if (error) throw error
    mutation = (Reflect.get(service, method) as (input: unknown) => Promise<unknown>).call(service, args)
  }
  await staffGate({ method: "POST", url: path, body: {}, scope, headers: {}, socket: {}, auth_context: { actor_id: "caller", actor_type: change.startsWith("key-") ? "api-key" : "user" } } as never, res as never, next)
  await entered
  if (change === "demotion") role = "support"
  if (change.startsWith("key-")) role = change.slice(4)
  if (change === "deletion") live = false
  if (change === "deactivation") metadata = { status: "DEACTIVATED" }
  resume()
  await expect(mutation).rejects.toThrow(/Staff access/)
  expect(write).not.toHaveBeenCalled()
})
