import { MikroOrmBase } from "@medusajs/framework/utils"
import { guardStaffTransactions, protectStaffRepository, withStaffAuthorization } from "../../../modules/staff/authorization"

// Use Medusa's real repository transaction entry, replacing only its database manager.
class Repository extends MikroOrmBase {
  constructor(manager: unknown) { super({ manager }) }
}

guardStaffTransactions()

it.each(["demotion", "deletion", "deactivation"])
("rejects caller %s while waiting for the transaction", async (change) => {
  let ready!: () => void
  let resume!: () => void
  const waiting = new Promise<void>((resolve) => { ready = resolve })
  const wait = new Promise<void>((resolve) => { resume = resolve })
  let caller: { role: string; metadata: Record<string, unknown> | null } | undefined = { role: "owner", metadata: null }
  const execute = jest.fn(async (sql: string) => sql.startsWith("update") ? [] : caller ? [caller] : [])
  const repository = new Repository({ transactional: async (callback: (manager: unknown) => Promise<unknown>) => { ready(); await wait; return callback({ execute }) } })
  protectStaffRepository(repository)
  const mutate = jest.fn(async () => "committed")
  const request = withStaffAuthorization({ actorId: "caller", permissions: ["staff.manage"] }, () => repository.transaction(mutate))
  await waiting
  if (change === "demotion") caller!.role = "support"
  if (change === "deletion") caller = undefined
  if (change === "deactivation") caller!.metadata = { status: "DEACTIVATED" }
  resume()
  await expect(request).rejects.toThrow(/Staff access/)
  expect(mutate).not.toHaveBeenCalled()
  expect(execute.mock.calls[0][0]).toMatch(/staff_owner_guard/)
})

it("leaves trusted scripts without an admitted credential outside the staff check", async () => {
  const execute = jest.fn()
  const repository = new Repository({ transactional: async (callback: (manager: unknown) => Promise<unknown>) => callback({ execute }) })
  protectStaffRepository(repository)
  expect(await repository.transaction(async () => "script")).toBe("script")
  expect(execute).not.toHaveBeenCalled()
})

it("keeps authorization attached to existing native repositories after module reload", async () => {
  const execute = jest.fn(async (sql: string) => sql.startsWith("update") ? [] : [{ role: "support", metadata: null }])
  const repository = new Repository({ transactional: async (callback: (manager: unknown) => Promise<unknown>) => callback({ execute }) })
  protectStaffRepository(repository)
  let reloaded!: typeof import("../../../modules/staff/authorization")
  jest.isolateModules(() => { reloaded = require("../../../modules/staff/authorization") })
  const mutate = jest.fn(async () => "committed")
  await expect(reloaded.withStaffAuthorization({ actorId: "caller", permissions: ["staff.manage"] }, () => repository.transaction(mutate))).rejects.toThrow(/Staff access/)
  expect(mutate).not.toHaveBeenCalled()
})

// Commerce repositories are not members of a staff-only registration list.
it.each(["payments.capture", "payments.refund", "orders.fulfil", "inventory.edit", "customers.edit"] as const)
("rejects an unregistered commerce transaction requiring %s after demotion", async (permission) => {
  const execute = jest.fn(async (sql: string) => sql.startsWith("update") ? [] : [{ role: "accountant", metadata: null }])
  const repository = new Repository({ transactional: async (callback: (manager: unknown) => Promise<unknown>) => callback({ execute }) })
  const mutate = jest.fn(async () => "committed")
  await expect(withStaffAuthorization({ actorId: "caller", permissions: [permission] }, () => repository.transaction(mutate))).rejects.toThrow(/Staff access/)
  expect(mutate).not.toHaveBeenCalled()
})

it("replaces a retained earlier guard while preserving the current caller at the real write", async () => {
  const current = MikroOrmBase.prototype.transaction
  const storage = Reflect.get(globalThis, Symbol.for("rapidfire.staff.authorization-state")).authorization
  const legacy: typeof current = function (task) {
    return this.getFreshManager().transactional(async (manager: unknown) => {
      // A retained old implementation cannot understand later consequence authority.
      if (storage.getStore()) throw new Error("Retained old authorization implementation")
      return task(manager as never)
    })
  }
  Reflect.set(legacy, Symbol.for("rapidfire.staff.transaction-authorization-all-modules-v2"), true)
  try {
    MikroOrmBase.prototype.transaction = legacy
    guardStaffTransactions()
    const execute = jest.fn(async (sql: string) => sql.startsWith("update") ? [] : [{ role: "owner", metadata: null }])
    const repository = new Repository({ transactional: async (action: (manager: unknown) => Promise<unknown>) => action({ execute }) })
    await expect(withStaffAuthorization({ actorId: "caller", permissions: ["staff.manage"] }, () => repository.transaction(async () => {
      expect(storage.getStore()).toEqual({ actorId: "caller", permissions: ["staff.manage"] })
      return "current"
    }))).resolves.toBe("current")
    expect(execute).toHaveBeenCalled()
  } finally { MikroOrmBase.prototype.transaction = current }
})

it.each(["payments.capture", "payments.refund", "orders.fulfil", "inventory.edit", "customers.edit"] as const)
("rechecks API-key identity and role under the transaction mutex for %s", async (permission) => {
  const execute = jest.fn(async (sql: string, parameters?: unknown[]) => {
    if (sql.startsWith("update")) return []
    expect(parameters).toEqual(["key_caller"])
    return sql.includes("from api_key") ? [{ type: "secret", role: "integration", revoked_at: null }] : [{ role: "owner" }]
  })
  const repository = new Repository({ transactional: async (action: (manager: unknown) => Promise<unknown>) => action({ execute }) })
  const mutate = jest.fn(async () => "committed")
  await expect(withStaffAuthorization({ actorId: "key_caller", actorType: "api-key", permissions: [permission] }, () => repository.transaction(mutate))).rejects.toThrow(/Staff access/)
  expect(mutate).not.toHaveBeenCalled()
  expect(execute.mock.calls[0][0]).toMatch(/staff_owner_guard/)
  expect(execute.mock.calls[1][0]).toMatch(/staff_api_key_role/)
})

it.each([
  { role: null, type: "secret", revoked_at: null, allowed: true },
  { role: "manager", type: "secret", revoked_at: null, allowed: true },
  { role: "unknown", type: "secret", revoked_at: null, allowed: false },
  { role: "manager", type: "secret", revoked_at: "revoked", allowed: false },
  { role: "manager", type: "publishable", revoked_at: null, allowed: false },
  undefined,
])("preserves legacy key access and rejects invalid credentials: %j", async (key) => {
  const execute = jest.fn(async (sql: string) => sql.startsWith("update") ? [] : key ? [key] : [])
  const repository = new Repository({ transactional: async (action: (manager: unknown) => Promise<unknown>) => action({ execute }) })
  const mutate = jest.fn(async () => "committed")
  const result = withStaffAuthorization({ actorId: "key_caller", actorType: "api-key", permissions: ["payments.refund"] }, () => repository.transaction(mutate))
  if (key?.allowed) {
    await expect(result).resolves.toBe("committed")
    expect(mutate).toHaveBeenCalledTimes(1)
  } else {
    await expect(result).rejects.toThrow(/Staff access/)
    expect(mutate).not.toHaveBeenCalled()
  }
})

it.each(["user", "api-key"].flatMap((actorType) => [{ actorType, permissions: [] }, { actorType, permissions: ["reports.view" as const] }]))("refuses integration mutation context even with overlapping permissions: %j", async ({ actorType, permissions }) => {
  const execute = jest.fn(async (sql: string) => sql.startsWith("update") ? [] : [{ type: "secret", role: "integration", revoked_at: null }])
  const repository = new Repository({ transactional: async (action: (manager: unknown) => Promise<unknown>) => action({ execute }) })
  const mutate = jest.fn(async () => "committed")
  await expect(withStaffAuthorization({ actorId: "key_caller", actorType: actorType as "user" | "api-key", permissions }, () => repository.transaction(mutate))).rejects.toThrow(/Staff access/)
  expect(mutate).not.toHaveBeenCalled()
})
