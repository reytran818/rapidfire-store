import { setFixtureStaffRole, assignFixtureStaffRole } from "./role-fixture"
import { DELETE } from "../../../api/admin/users/[id]/route"
import { EventEmitter } from "node:events"
import * as alerts from "../alerts"
import { annotateAudit, staffGate } from "../gate"
import { forgetRole, roleOf } from "../role-lookup"
import { ROLE_LOCK_KEY } from "../owners"
import { POST as assignRole } from "../../../api/admin/staff/roles/[userId]/route"
import { POST as bulk } from "../../../api/admin/staff/orders/bulk/route"
import { fulfilOrder, shipOrder } from "../order-actions"
import { composedAccessSnapshot } from "./access-snapshot-fixture"

jest.mock("@medusajs/core-flows", () => ({
  removeUserAccountWorkflow: (scope: { resolve(key: string): { deleteUser(id: string): Promise<void> } }) => ({
    run: async ({ input }: { input: { userId: string } }) => { await scope.resolve("user").deleteUser(input.userId); return { result: undefined } },
  }),
}))
jest.mock("../alerts", () => ({
  ...jest.requireActual("../alerts"),
  alertRoleChange: jest.fn(async () => undefined),
  alertLargeMoney: jest.fn(async () => undefined),
}))
jest.mock("../order-actions", () => ({ fulfilOrder: jest.fn(), shipOrder: jest.fn() }))

function fixture(roles: Record<string, string> = { user_1: "owner", user_2: "owner" }) {
  const live = new Set(Object.keys(roles))
  const entries: Array<Record<string, unknown>> = []
  const lockKeys: string[] = []
  let pending = Promise.resolve()
  const services = {
    staff: {
      listStaffApiKeyRoles: async () => [],
      setStaffRole: (userId: string, role: string | null, actorId: string | null) => setFixtureStaffRole(scope as never, userId, role, actorId),
      assignStaffRole: (userId: string, role: string | null, actor: { id: string; type: "user" | "api-key" }) => assignFixtureStaffRole(scope as never, userId, role, actor),
      markRoleAlertDelivered: async () => undefined,
      pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async (filter: { user_id?: string; role?: string }) => Object.entries(roles)
        .filter(([id, role]) => (!filter.user_id || id === filter.user_id) && (!filter.role || role === filter.role))
        .map(([id, role]) => ({ id: `assignment_${id}`, user_id: id, role })),
      updateStaffRoleAssignments: async (input: { id: string; role: string }) => { roles[input.id.replace("assignment_", "")] = input.role },
      createStaffAuditEntries: async (entry: Record<string, unknown>) => {
        entries.push(entry)
        return { id: `audit_${entries.length}` }
      },
    },
    user: {
      listUsers: async (filter: { id: string | string[] }) => [...live].filter((id) => [filter.id].flat().includes(id)).map((id) => ({ id })),
      deleteUser: async (id: string) => { live.delete(id) },
    },
    auth: { listAuthIdentities: async () => [{ id: "auth_bound" }] },
    event_bus: { releaseGroupedEvents: async () => undefined, clearGroupedEvents: async () => undefined },
    payment: { retrievePayment: async () => ({ id: "pay_test", amount: 750 }) },
    locking: {
      execute: async (key: string, fn: () => Promise<unknown>) => {
        lockKeys.push(key)
        const next = pending.then(fn)
        pending = next.then(() => undefined, () => undefined)
        return next
      },
    },
    logger: { error: () => undefined, warn: () => undefined },
  }
  const scope = { resolve: (key: string) => services[key as keyof typeof services] }
  const response = () => {
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200, writableFinished: false, locals: {}, payload: undefined as unknown,
      status(code: number) { res.statusCode = code; return res },
      json(payload: unknown) { res.payload = payload; res.end(); return res },
      end() { return res },
    })
    return res
  }
  const request = (actor: string, method: string, url: string, body: unknown = {}, actorType = "user") => ({
    scope, method, url, originalUrl: url, params: { id: url.split("/").pop() }, body, headers: {}, socket: {},
    auth_context: { actor_id: actor, actor_type: actorType },
  })
  return { live, roles, entries, scope, response, request, lockKeys }
}

// Exercise the gate followed by the protected route, as Medusa dispatches the request.
async function dispatch(req: Parameters<typeof staffGate>[0], res: Parameters<typeof staffGate>[1], next: Parameters<typeof staffGate>[2]) {
  let allowed = false
  let refused = false
  let refusal: unknown
  await staffGate(req, res, ((error?: unknown) => {
    if (error) { refused = true; refusal = error }
    else allowed = true
  }) as never)
  if (refused) return next(refusal)
  if (allowed && req.method === "DELETE" && req.url.startsWith("/admin/users/")) {
    try { await DELETE(req as never, res) } catch (error) { return next(error) }
    return
  }
  return next()
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 30))
beforeEach(() => {
  forgetRole()
  jest.clearAllMocks()
})
afterEach(() => jest.restoreAllMocks())

it("serializes two owners deleting each other and preserves one live owner", async () => {
  const f = fixture()
  const errors: unknown[] = []
  let fallthrough = 0
  await Promise.all([
    dispatch(f.request("user_1", "DELETE", "/admin/users/user_2") as never, f.response() as never, ((e?: unknown) => e ? errors.push(e) : fallthrough++) as never),
    dispatch(f.request("user_2", "DELETE", "/admin/users/user_1") as never, f.response() as never, ((e?: unknown) => e ? errors.push(e) : fallthrough++) as never),
  ])
  expect(f.live.size).toBe(1)
  expect(fallthrough).toBe(0)
  expect(errors).toHaveLength(1)
  expect(f.lockKeys).toEqual([ROLE_LOCK_KEY, ROLE_LOCK_KEY])
})

it("counts no orphan owners and refuses deleting the last live owner", async () => {
  const f = fixture()
  f.live.delete("user_2")
  const errors: unknown[] = []
  await dispatch(f.request("apk_test", "DELETE", "/admin/users/user_1", {}, "api-key") as never, f.response() as never, ((e?: unknown) => { errors.push(e) }) as never)
  expect(f.live.has("user_1")).toBe(true)
  expect(errors[0]).toMatchObject({ type: "not_allowed" })
})

it("keeps core self-deletion protection for owner accounts", async () => {
  const f = fixture()
  const errors: unknown[] = []
  await dispatch(f.request("user_1", "DELETE", "/admin/users/user_1") as never, f.response() as never, ((e?: unknown) => { errors.push(e) }) as never)
  expect(f.live.has("user_1")).toBe(true)
  expect(errors[0]).toMatchObject({ type: "not_allowed" })
})

it("distinguishes a live unassigned user from a deleted user even with an orphan assignment", async () => {
  const f = fixture()
  f.live.add("user_new")
  expect(await roleOf(f.scope as never, "user_new")).toBeNull()
  await expect(roleOf(f.scope as never, "user_deleted")).rejects.toMatchObject({ type: "unauthorized" })
  f.live.delete("user_2")
  await expect(roleOf(f.scope as never, "user_2")).rejects.toMatchObject({ type: "unauthorized" })
})

it.each(["/admin/customers", "/admin/orders", "/admin/users/user_deleted", "/admin/staff/me"])("denies an existing token from a deleted user on %s", async (url) => {
  const f = fixture()
  const errors: unknown[] = []
  let passed = false
  await dispatch(f.request("user_deleted", "GET", url) as never, f.response() as never, ((e?: unknown) => e ? errors.push(e) : passed = true) as never)
  expect(passed).toBe(false)
  expect(errors[0]).toMatchObject({ type: "unauthorized" })
})

it("waits for a disconnected role grant to complete, then records its late annotation and alert once", async () => {
  const f = fixture()
  const res = f.response()
  await dispatch(f.request("user_1", "POST", "/admin/staff/roles/user_2", { role: "manager" }) as never, res as never, (() => undefined) as never)
  res.emit("close")
  await flush()
  expect(f.entries).toHaveLength(0)
  annotateAudit(res as never, {
    changes: { before: { role: "support" }, after: { role: "manager" } },
    roleChange: { targetUserId: "user_2", from: "support", to: "manager" },
  })
  res.json({ changed: true })
  res.emit("close")
  await flush()
  expect(f.entries).toHaveLength(1)
  expect(f.entries[0]).toMatchObject({ outcome: "aborted", changes: { before: { role: "support" }, after: { role: "manager" } } })
  expect(alerts.alertRoleChange).toHaveBeenCalledTimes(1)
  expect(alerts.alertRoleChange).toHaveBeenCalledWith(f.scope, expect.objectContaining({ targetUserId: "user_2", to: "manager" }))
})

it.each(["capture", "refund"])("audits and alerts the server-side full payment amount for an empty %s body, even with filtered response fields", async (action) => {
  const f = fixture()
  const res = f.response()
  await dispatch(f.request("user_1", "POST", `/admin/payments/pay_test/${action}`, {}) as never, res as never, (() => undefined) as never)
  res.json({ payment: { id: "pay_test" } })
  res.writableFinished = true
  res.emit("finish")
  await flush()
  expect(f.entries[0]).toMatchObject({ outcome: "ok", amount: 750, action: action === "capture" ? "payments.captured" : "payments.refunded" })
  expect(alerts.alertLargeMoney).toHaveBeenCalledWith(f.scope, expect.objectContaining({ amount: 750 }))
})

it.each(["fulfil", "ship"] as const)("allows API-key bulk %s using the gate's full-access classification", async (action) => {
  const f = fixture()
  const res = f.response()
  const result = { order_id: "order_test", display_id: null, status: "done", message: "Done" }
  jest.mocked(fulfilOrder).mockResolvedValue(result as never)
  jest.mocked(shipOrder).mockResolvedValue(result as never)
  await bulk(f.request("apk_test", "POST", "/admin/staff/orders/bulk", { action, orders: [{ order_id: "order_test" }] }, "api-key") as never, res as never)
  expect(res.payload).toMatchObject({ done: 1, failed: 0, results: [result] })
})

it("expires cached roles without giving deleted users read-only access", async () => {
  const f = fixture()
  const clock = jest.spyOn(Date, "now").mockReturnValue(100_000)
  expect(await roleOf(f.scope as never, "user_2")).toBe("owner")
  f.live.delete("user_2")
  clock.mockReturnValue(105_001)
  await expect(roleOf(f.scope as never, "user_2")).rejects.toMatchObject({ type: "unauthorized" })
})

it("serializes an owner deletion with a role demotion so at least one live owner remains", async () => {
  const f = fixture()
  const req = { ...f.request("user_1", "POST", "/admin/staff/roles/user_2", { role: "support" }), params: { userId: "user_2" } }
  const outcomes = await Promise.allSettled([
    assignRole(req as never, f.response() as never),
    dispatch(f.request("apk_test", "DELETE", "/admin/users/user_1", {}, "api-key") as never, f.response() as never, ((error?: unknown) => { if (error) throw error }) as never),
  ])
  expect([...f.live].filter((id) => f.roles[id] === "owner")).toHaveLength(1)
  expect(outcomes.some((r) => r.status === "rejected")).toBe(true)
  expect(f.lockKeys).toEqual([ROLE_LOCK_KEY, ROLE_LOCK_KEY])
})

it("removes a nonowner using the core workflow and returns the normal deletion response", async () => {
  const f = fixture({ user_1: "owner", user_2: "support" })
  const res = f.response()
  await dispatch(f.request("user_1", "DELETE", "/admin/users/user_2") as never, res as never, (() => { throw new Error("Must not fall through to an unlocked deletion") }) as never)
  expect(f.live.has("user_2")).toBe(false)
  expect(res.payload).toEqual({ id: "user_2", object: "user", deleted: true })
})

it("keeps explicit partial capture amounts and suppresses alerts on a failed disconnected action", async () => {
  const f = fixture()
  const res = f.response()
  await dispatch(f.request("user_1", "POST", "/admin/payments/pay_test/capture", { amount: 25 }) as never, res as never, (() => undefined) as never)
  res.emit("close")
  res.status(400).json({ message: "Cannot capture" })
  await flush()
  expect(f.entries[0]).toMatchObject({ outcome: "aborted", amount: 25 })
  expect(alerts.alertLargeMoney).not.toHaveBeenCalled()
})

it("keeps bulk fulfilment forbidden for support users", async () => {
  const f = fixture({ user_1: "support" })
  await expect(bulk(f.request("user_1", "POST", "/admin/staff/orders/bulk", { action: "fulfil", orders: [{ order_id: "order_test" }] }) as never, f.response() as never)).rejects.toMatchObject({ type: "forbidden" })
})
