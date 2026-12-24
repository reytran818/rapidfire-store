import { Modules } from "@medusajs/framework/utils"
import { staffGate } from "../gate"
import { forgetRole } from "../role-lookup"
import { DELETE } from "../../../api/admin/users/[id]/route"
import { EventEmitter } from "node:events"
import { composedAccessSnapshot } from "./access-snapshot-fixture"

const remove = jest.fn()
jest.mock("@medusajs/core-flows", () => ({ removeUserAccountWorkflow: () => ({ run: remove }) }))

it("serializes owner deletion so two owners cannot delete each other", async () => {
  forgetRole()
  const live = new Set(["owner_a", "owner_b"])
  const roles = [...live].map((user_id) => ({ id: `role_${user_id}`, user_id, role: "owner" }))
  let tail = Promise.resolve()
  const lock = { execute: async (_key: string, fn: () => Promise<unknown>) => {
    const previous = tail
    let release!: () => void
    tail = new Promise<void>((r) => { release = r })
    await previous
    try { return await fn() } finally { release() }
  } }
  const users = { listUsers: async (f: any) => [...live].filter((id) => Array.isArray(f.id) ? f.id.includes(id) : f.id === id).map((id) => ({ id })) }
  const staff = { pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async (f: any) => roles.filter((r) => f.role ? r.role === f.role : r.user_id === f.user_id), createStaffAuditEntries: async () => ({ id: "audit" }) }
  const scope = { resolve: (key: string) => key === Modules.USER ? users : key === Modules.LOCKING ? lock : key === Modules.AUTH ? { listAuthIdentities: async () => [{ id: "auth_bound" }] } : key === Modules.EVENT_BUS ? { releaseGroupedEvents: async () => undefined, clearGroupedEvents: async () => undefined } : key === "staff" ? staff : { error() {} } }
  remove.mockImplementation(async ({ input }: any) => { live.delete(input.userId); return { result: input.userId } })
  const run = async (actor: string, target: string) => {
    const errors: unknown[] = []
    const res = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: true, locals: {}, json: () => undefined, status: () => res })
    const req = { method: "DELETE", originalUrl: `/admin/users/${target}`, url: `/admin/users/${target}`, params: { id: target }, scope, body: {}, headers: {}, socket: {}, auth_context: { actor_id: actor, actor_type: "user" } }
    await staffGate(req as never, res as never, ((e: unknown) => { if (e) errors.push(e) }) as never)
    if (!errors.length) {
      try { await DELETE(req as never, res as never) } catch (error) { errors.push(error) }
    }
    return errors
  }
  const outcomes = await Promise.all([run("owner_a", "owner_b"), run("owner_b", "owner_a")])
  expect(live.size).toBe(1)
  expect(remove).toHaveBeenCalledTimes(1)
  expect(outcomes.flat()).toHaveLength(1)
})
