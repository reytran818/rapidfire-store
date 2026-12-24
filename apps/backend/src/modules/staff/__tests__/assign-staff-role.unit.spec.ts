import StaffModuleService from "../service"

// The caller's authority is decided inside the role transaction, after the owner-guard row lock, on the caller's and the
// target's roles as read in that same transaction (owner decision 2026-12-04, managers create staff).
type Row = { role: string | null; status?: string; deleted?: boolean }
function fixture(users: Record<string, Row>, keys: Record<string, { role: string | null; revoked?: boolean }> = {}) {
  const order: string[] = []
  const writes: Array<{ userId: string; role: string | null }> = []
  const adapter = {
    flush: jest.fn(async () => undefined),
    execute: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("staff_owner_guard")) { order.push("guard"); return [] }
      if (sql.includes("from api_key k")) {
        order.push("actor")
        const key = keys[params[0] as string]
        return key ? [{ type: "secret", revoked_at: key.revoked ? new Date() : null, role: key.role }] : []
      }
      if (sql.includes('select u.metadata,')) {
        order.push("actor")
        const user = users[params[0] as string]
        return user && !user.deleted ? [{ metadata: user.status ? { status: user.status } : {}, role: user.role }] : []
      }
      if (sql.includes('from "user" u where u.id')) return [{ id: params[0], metadata: {}, bound: true }]
      if (sql.includes("current_setting('rapidfire.staff_role_entry'")) return [{ id: "stfaud_1" }]
      return []
    }),
  }
  const service = new (StaffModuleService as unknown as new (c: object) => StaffModuleService)({})
  Object.assign(service, {
    baseRepository_: { getFreshManager: () => adapter, transaction: async (action: (m: object) => Promise<unknown>) => action(adapter) },
    pendingStaffAccount: async () => null, listStaffRoleAssignments: async ({ user_id }: { user_id: string }) => {
      order.push(`target:${user_id}`)
      const role = users[user_id]?.role
      return role ? [{ id: `sra_${user_id}`, user_id, role }] : []
    },
    createStaffRoleAssignments: async (row: { user_id: string; role: string }) => { writes.push({ userId: row.user_id, role: row.role }) },
    updateStaffRoleAssignments: async (row: { id: string; role: string }) => { writes.push({ userId: row.id.replace("sra_", ""), role: row.role }) },
    deleteStaffRoleAssignments: async (id: string) => { writes.push({ userId: id.replace("sra_", ""), role: null }) },
  })
  return { service, writes, order }
}

const people = (): Record<string, Row> => ({
  user_owner: { role: "owner" }, user_manager: { role: "manager" }, user_manager2: { role: "manager" },
  user_support: { role: "support" }, user_new: { role: null }, user_legacy: { role: "legacy_full" }, user_catalog: { role: "catalog" },
  user_accountant: { role: "accountant" },
})
const asManager = { id: "user_manager", type: "user" as const }

describe("assignStaffRole decides authority inside the role transaction", () => {
  it("a manager gives a role below manager to a new account, after the guard lock and on fresh reads", async () => {
    const f = fixture(people())
    await expect(f.service.assignStaffRole("user_new", "catalog", asManager)).resolves.toMatchObject({ changed: true })
    expect(f.writes).toEqual([{ userId: "user_new", role: "catalog" }])
    expect(f.order.slice(0, 3)).toEqual(["guard", "actor", "target:user_new"])
  })

  it.each([
    ["owner", "user_new"], ["manager", "user_new"], ["owner", "user_support"], ["manager", "user_support"],
  ])("FAILS if a manager can assign %s (target %s)", async (role, target) => {
    const f = fixture(people())
    await expect(f.service.assignStaffRole(target, role, asManager)).rejects.toThrow(/Only an owner/)
    expect(f.writes).toEqual([])
  })

  it.each(["user_owner", "user_manager2", "user_legacy"])("FAILS if a manager can change %s", async (target) => {
    const f = fixture(people())
    await expect(f.service.assignStaffRole(target, "support", asManager)).rejects.toThrow(/Only an owner/)
    await expect(f.service.assignStaffRole(target, null, asManager)).rejects.toThrow(/Only an owner/)
    expect(f.writes).toEqual([])
  })

  it("FAILS if a manager can change their own role", async () => {
    const f = fixture(people())
    await expect(f.service.assignStaffRole("user_manager", "support", asManager)).rejects.toThrow(/own role/)
    expect(f.writes).toEqual([])
  })

  it("a manager demoted (or deactivated, or deleted) before the transaction holds nothing", async () => {
    for (const change of [{ role: "support" }, { role: "manager", status: "DEACTIVATED" }, { role: "manager", deleted: true }]) {
      const users = people()
      users.user_manager = change
      const f = fixture(users)
      await expect(f.service.assignStaffRole("user_new", "catalog", asManager)).rejects.toThrow(/Only an owner or manager/)
      expect(f.writes).toEqual([])
    }
  })

  it("an owner may give owner and manager and remove roles", async () => {
    const f = fixture(people())
    await f.service.assignStaffRole("user_new", "manager", { id: "user_owner", type: "user" })
    await f.service.assignStaffRole("user_support", null, { id: "user_owner", type: "user" })
    expect(f.writes).toEqual([{ userId: "user_new", role: "manager" }, { userId: "user_support", role: null }])
  })

  it("an agent role or no role cannot change roles at all", async () => {
    for (const actor of ["user_catalog", "user_new", "user_support"]) {
      const f = fixture(people())
      await expect(f.service.assignStaffRole("user_new", "support", { id: actor, type: "user" })).rejects.toThrow(/Only an owner or manager/)
    }
  })

  it("API keys: an unassigned secret key keeps full access, an integration or revoked key holds nothing", async () => {
    const f = fixture(people(), { apk_free: { role: null }, apk_int: { role: "integration" }, apk_gone: { role: null, revoked: true } })
    await expect(f.service.assignStaffRole("user_new", "manager", { id: "apk_free", type: "api-key" })).resolves.toMatchObject({ changed: true })
    await expect(f.service.assignStaffRole("user_support", "catalog", { id: "apk_int", type: "api-key" })).rejects.toThrow(/Only an owner or manager/)
    await expect(f.service.assignStaffRole("user_support", "catalog", { id: "apk_gone", type: "api-key" })).rejects.toThrow(/Only an owner or manager/)
  })

  it("FAILS if a manager can give accountant or change an accountant (owner question 73); an owner can", async () => {
    const f = fixture(people())
    await expect(f.service.assignStaffRole("user_new", "accountant", asManager)).rejects.toMatchObject({
      type: "forbidden",
      message: "Only an owner can give the Read-only / accountant role: it shows what each person is paid.",
    })
    await expect(f.service.assignStaffRole("user_accountant", "support", asManager)).rejects.toThrow(/Only an owner can change the role of a Read-only/)
    expect(f.writes).toEqual([])
    await f.service.assignStaffRole("user_new", "accountant", { id: "user_owner", type: "user" })
    expect(f.writes).toEqual([{ userId: "user_new", role: "accountant" }])
  })

  it("refuses an unknown role before any read", async () => {
    const f = fixture(people())
    await expect(f.service.assignStaffRole("user_new", "superuser", { id: "user_owner", type: "user" })).rejects.toThrow(/Unknown staff role/)
    expect(f.order).toEqual([])
  })
})
