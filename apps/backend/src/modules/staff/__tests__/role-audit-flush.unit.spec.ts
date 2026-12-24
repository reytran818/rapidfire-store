import StaffModuleService from "../service"

// Medusa's generated create/update only persist() into the unit of work; the INSERT (and so the audit trigger that
// sets rapidfire.staff_role_entry) runs at flush. The service must flush before it reads the setting. This fake
// reproduces that deferral, which the plain-SQL adapter in owner-database.spec.ts cannot.
function fixture() {
  let pending = false
  let flushed = false
  const adapter = {
    flush: jest.fn(async () => { if (pending) { flushed = true; pending = false } }),
    execute: jest.fn(async (sql: string) => {
      if (sql.includes('from "user"')) return [{ id: "user_1", metadata: {}, bound: true }]
      if (sql.includes("current_setting('rapidfire.staff_role_entry'")) return [{ id: flushed ? "stfaud_1" : null }]
      return []
    }),
  }
  const service = new (StaffModuleService as unknown as new (c: object) => StaffModuleService)({})
  Object.assign(service, {
    baseRepository_: { getFreshManager: () => adapter, transaction: async (action: (m: object) => Promise<unknown>) => action(adapter) },
    pendingStaffAccount: async () => null, listStaffRoleAssignments: async () => [],
    createStaffRoleAssignments: async () => { pending = true },
  })
  return { service, adapter }
}

it("flushes the pending assignment so the audit trigger has run before the entry id is read", async () => {
  const { service, adapter } = fixture()
  await expect(service.setStaffRole("user_1", "owner", null)).resolves.toEqual({ before: null, changed: true, entryId: "stfaud_1" })
  expect(adapter.flush).toHaveBeenCalled()
})

it("names the fix when the audit is really missing", async () => {
  const { service, adapter } = fixture()
  adapter.execute.mockImplementation(async (sql: string) => sql.includes('from "user"') ? [{ id: "user_1", metadata: {}, bound: true }] : sql.includes("current_setting") ? [{ id: null }] : [])
  await expect(service.setStaffRole("user_1", "owner", null)).rejects.toThrow(/db:migrate/)
})
