import { setFixtureStaffRole, assignFixtureStaffRole } from "./role-fixture"
import { EventEmitter } from "node:events"
import { POST } from "../../../api/admin/staff/roles/[userId]/route"
import assignStaffRole from "../../../scripts/assign-staff-role"
import { sendEmail } from "../../email/send"
import { staffGate } from "../gate"
import { forgetRole } from "../role-lookup"
import { composedAccessSnapshot } from "./access-snapshot-fixture"

jest.mock("../../email/config", () => {
  const actual = jest.requireActual("../../email/config")
  return {
    ...actual,
    loadEmailRuntimeConfig: () => actual.loadEmailRuntimeConfig({
      NODE_ENV: "test", EMAIL_PROVIDER: "none", STAFF_ALERT_EMAILS: "security@example.com",
      MEDUSA_BACKEND_URL: "http://localhost:12070", STOREFRONT_URL: "http://localhost:12071",
    }),
  }
})
// Keep audit and alert construction real; replace only the outbound delivery boundary.
jest.mock("../../email/send", () => ({
  ...jest.requireActual("../../email/send"),
  sendEmail: jest.fn(async () => ({ status: "sent" })),
}))

function fixture(before: string | null, releaseFailure = false) {
  const roles = new Map<string, string>([["user_actor", "owner"], ...(before ? [["user_target", before] as [string, string]] : [])])
  const entries: Array<Record<string, unknown>> = []
  const service = {
    setStaffRole: (userId: string, role: string | null, actorId: string | null) => setFixtureStaffRole(scope, userId, role, actorId),
    assignStaffRole: (userId: string, role: string | null, actor: { id: string; type: "user" | "api-key" }) => assignFixtureStaffRole(scope, userId, role, actor),
    deliverRoleAlert: async (_id: string, send: () => Promise<boolean>) => { await send() },
    markRoleAlertDelivered: async () => undefined,
    pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async (f: { user_id?: string; role?: string }) => [...roles].filter(([id, role]) => (!f.user_id || id === f.user_id) && (!f.role || role === f.role)).map(([user_id, role]) => ({ id: `assignment_${user_id}`, user_id, role })),
    createStaffRoleAssignments: async (row: { user_id: string; role: string }) => { roles.set(row.user_id, row.role) },
    updateStaffRoleAssignments: async (row: { id: string; role: string }) => { roles.set(row.id.replace("assignment_", ""), row.role) },
    deleteStaffRoleAssignments: async (id: string) => { roles.delete(id.replace("assignment_", "")) },
    createStaffAuditEntries: async (row: Record<string, unknown>) => { entries.push(row); return { id: `audit_${entries.length}` } },
  }
  const scope = {
    resolve: (key: string) => {
      if (key === "auth") return { listAuthIdentities: async () => [{ id: "auth_bound" }] }
      if (key === "staff") return service
      if (key === "user") return { listUsers: async (f: { id?: string | string[] }) => ["user_actor", "user_target"].filter((id) => !f.id || (Array.isArray(f.id) ? f.id.includes(id) : id === f.id)).map((id) => ({ id, email: `${id}@example.com`, metadata: null })) }
      if (key === "locking") return { execute: async (_key: string, action: () => Promise<unknown>) => { const result = await action(); if (releaseFailure) throw new Error("lock release failure"); return result } }
      if (key === "notification") return { listNotifications: async () => [] }
      throw new Error(`Unexpected service ${key}`)
    },
  }
  return { roles, entries, scope }
}

beforeEach(() => { forgetRole(); jest.clearAllMocks(); jest.spyOn(console, "log").mockImplementation(() => undefined) })
afterEach(() => jest.restoreAllMocks())

async function change(path: string, f: ReturnType<typeof fixture>, role: string | null, disconnected = false) {
  if (path === "script") {
    await assignStaffRole({ container: f.scope, args: ["--email=user_target@example.com", `--role=${role ?? "none"}`] } as never)
    return
  }
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200, writableFinished: !disconnected, locals: {},
    end: () => undefined, json: (_body: unknown) => res.end(),
  })
  const req = {
    method: "POST", url: "/admin/staff/roles/user_target", originalUrl: "/admin/staff/roles/user_target",
    params: { userId: "user_target" }, body: { role }, scope: f.scope, headers: {}, socket: {},
    auth_context: { actor_id: "user_actor", actor_type: "user" },
  }
  let error: unknown
  await staffGate(req as never, res as never, ((err?: unknown) => { error = err }) as never)
  expect(error).toBeUndefined()
  if (disconnected) res.emit("close")
  try {
    await POST(req as never, res as never)
  } catch (error) {
    res.statusCode = 500
    res.end()
    res.emit("finish")
    await new Promise<void>((resolve) => setImmediate(resolve))
    throw error
  }
  if (!disconnected) res.emit("finish")
  await new Promise<void>((resolve) => setImmediate(resolve))
}

it.each(["route", "script"].flatMap((path) => [
  [path, null, "owner"], [path, "support", "manager"], [path, "manager", "owner"], [path, "owner", "manager"],
]))("audits and alerts a successful %s grant from %s to %s", async (path, before, role) => {
  const f = fixture(before)
  await change(path as string, f, role)
  expect(f.roles.get("user_target")).toBe(role)
  expect(f.entries).toHaveLength(1)
  expect(f.entries[0]).toMatchObject({ action: "staff.role_changed", target_id: "user_target", changes: { before: { role: before }, after: { role } } })
  expect(sendEmail).toHaveBeenCalledTimes(1)
  expect(sendEmail).toHaveBeenCalledWith(f.scope, expect.objectContaining({
    trigger: "staff.role_escalation", idempotencyKey: expect.stringContaining(":role:audit_1:"),
    rendered: expect.objectContaining({ subject: expect.stringContaining(role === "owner" ? "Owner" : "Manager") }),
  }), expect.anything())
})

it.each(["owner", "manager"])("audits and alerts a successful %s grant after route disconnect", async (role) => {
  const f = fixture("support")
  await change("route", f, role, true)
  expect(f.entries).toHaveLength(1)
  expect(f.entries[0]).toMatchObject({ action: "staff.role_changed", outcome: "ok", changes: { before: { role: "support" }, after: { role } } })
  expect(sendEmail).toHaveBeenCalledTimes(1)
})

it.each(["route", "script"].flatMap((path) => [[path, "owner"], [path, "manager"]]))("does not alert an unchanged %s %s role", async (path, role) => {
  const f = fixture(role)
  await change(path, f, role)
  expect(f.entries).toHaveLength(path === "script" ? 0 : 1)
  expect(sendEmail).not.toHaveBeenCalled()
})

it.each(["route", "script"].flatMap((path) => [[path, "support"], [path, null]]))("audits but does not alert a %s demotion to %s", async (path, role) => {
  const f = fixture("owner")
  await change(path as string, f, role)
  expect(f.entries).toHaveLength(1)
  expect(f.entries[0]).toMatchObject({ action: "staff.role_changed", changes: { before: { role: "owner" }, after: { role } } })
  expect(sendEmail).not.toHaveBeenCalled()
})


it.each(["route", "script"].flatMap((path) => ["owner", "manager"].map((role) => [path, role])))
("retains the committed %s %s audit and alert when lock release fails", async (path, role) => {
  const f = fixture("support", true)
  await expect(change(path, f, role)).rejects.toThrow("lock release failure")
  expect(f.roles.get("user_target")).toBe(role)
  expect(f.entries).toHaveLength(1)
  expect(f.entries[0]).toMatchObject({ action: "staff.role_changed", outcome: "ok", changes: { before: { role: "support" }, after: { role } } })
  expect(sendEmail).toHaveBeenCalledTimes(1)
})
