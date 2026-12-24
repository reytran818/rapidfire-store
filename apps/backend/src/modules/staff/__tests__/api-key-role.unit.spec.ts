import StaffModuleService from "../service"

// Exercise the actual service and transaction decorators, replacing persistence only.
function fixture(actorRole = "owner", keyType = "secret") {
  let assignment: { id: string; api_key_id: string; role: string; assigned_by: string } | null = null
  const entries: Record<string, unknown>[] = []
  const execute = jest.fn(async (sql: string) => {
    if (sql.includes('from "user"')) return actorRole === "deleted" ? [] : [{ id: "user_owner", role: actorRole, bound: true, metadata: {} }]
    if (sql.includes("from api_key")) return [{ id: "apk_test", type: keyType }]
    return []
  })
  const adapter = { execute }
  const service = new (StaffModuleService as unknown as new (c: object) => StaffModuleService)({})
  const transaction = jest.fn(async (action: (manager: object) => Promise<unknown>) => {
    const before = assignment
    const count = entries.length
    try { return await action(adapter) } catch (error) { assignment = before; entries.splice(count); throw error }
  })
  Object.assign(service, {
    baseRepository_: { getFreshManager: () => adapter, transaction },
    listStaffApiKeyRoles: async () => assignment ? [assignment] : [],
    createStaffApiKeyRoles: async (row: typeof assignment) => { assignment = { ...row!, id: "key_role_test" }; return assignment },
    updateStaffApiKeyRoles: async (row: typeof assignment) => { assignment = { ...assignment!, ...row! }; return assignment },
    deleteStaffApiKeyRoles: async () => { assignment = null },
    createStaffAuditEntries: async (row: Record<string, unknown>) => { entries.push(row); return { id: "audit_test" } },
  })
  return { service, entries, execute, transaction, assignment: () => assignment }
}

it("commits the API-key role and safe before/after audit together, and is idempotent", async () => {
  const f = fixture()
  await expect(f.service.setApiKeyStaffRole("apk_test", "integration", "user_owner")).resolves.toMatchObject({ changed: true, before: null, entryId: "audit_test" })
  expect(f.assignment()).toMatchObject({ api_key_id: "apk_test", role: "integration", assigned_by: "user_owner" })
  expect(f.entries).toEqual([expect.objectContaining({ action: "staff.role_changed", target_type: "api-key", target_id: "apk_test", actor_id: "user_owner", actor_role: "owner", changes: { before: { role: null }, after: { role: "integration" } } })])
  await expect(f.service.setApiKeyStaffRole("apk_test", "integration", "user_owner")).resolves.toMatchObject({ changed: false })
  expect(f.entries).toHaveLength(1)
  await f.service.setApiKeyStaffRole("apk_test", null, "user_owner")
  expect(f.assignment()).toBeNull()
  expect(f.entries[1]).toMatchObject({ changes: { before: { role: "integration" }, after: { role: null } } })
})

it.each(["manager", "support", "integration", "legacy_full", "deleted"])("refuses assignment by %s", async (role) => {
  const f = fixture(role)
  await expect(f.service.setApiKeyStaffRole("apk_test", "integration", "user_owner")).rejects.toMatchObject({ type: "forbidden" })
  expect(f.assignment()).toBeNull()
  expect(f.entries).toHaveLength(0)
})

it("refuses publishable keys and unknown roles", async () => {
  await expect(fixture("owner", "publishable").service.setApiKeyStaffRole("apk_test", "integration", "user_owner")).rejects.toThrow()
  await expect(fixture().service.setApiKeyStaffRole("apk_test", "bogus", "user_owner")).rejects.toThrow()
})

it("rolls back assignment when the audit cannot be written", async () => {
  const f = fixture()
  Object.assign(f.service, { createStaffAuditEntries: async () => { throw new Error("audit unavailable") } })
  await expect(f.service.setApiKeyStaffRole("apk_test", "integration", "user_owner")).rejects.toThrow("audit unavailable")
  expect(f.assignment()).toBeNull()
})
