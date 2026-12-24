import { withStaffAuthorization } from "../../../modules/staff/authorization"
import StaffModuleService from "../../../modules/staff/service"

function fixture() {
  const rows = Array.from({ length: 105 }, (_, i) => ({ id: `parked_${i}`, retry_state: "reconcile", delivered_at: null }))
  rows.push({ id: "later_grant", retry_state: "pending", delivered_at: null })
  const execute = jest.fn(async (sql: string, args: unknown[] = []) => {
    if (sql.startsWith("select id, delivered_at")) return rows.filter((row) => row.id === args[0])
    if (sql.startsWith("update")) {
      const row = rows.find((row) => row.id === args[0])!
      if (sql.includes("retry_state = 'reconcile'")) row.retry_state = "reconcile"
      if (sql.includes("delivered_at = now()")) Object.assign(row, { delivered_at: new Date() })
      return []
    }
    return rows.filter((row) => !row.delivered_at && (!sql.includes("retry_state = 'pending'") || row.retry_state === "pending")).slice(0, 100)
  })
  const manager = { execute }
  const service = new (StaffModuleService as unknown as new (container: object) => StaffModuleService)({ baseRepository: {
    getFreshManager: () => manager, transaction: async (action: (manager: unknown) => Promise<unknown>) => action(manager),
  } })
  return { rows, service, execute }
}

it("more than 100 parked ambiguous grants cannot starve a later grant", async () => {
  const f = fixture()
  expect(await f.service.pendingRoleAlerts()).toEqual([expect.objectContaining({ id: "later_grant" })])
})

it("persists uncertainty separately from ordinary retries and settles confirmed acceptance", async () => {
  const f = fixture()
  await f.service.deliverRoleAlert("later_grant", async () => "uncertain" as never)
  expect(f.rows.find((row) => row.id === "later_grant")?.retry_state).toBe("reconcile")
  expect(await f.service.pendingRoleAlerts()).toHaveLength(0)
  await f.service.deliverRoleAlert("later_grant", async () => true)
  expect(f.rows.find((row) => row.id === "later_grant")?.delivered_at).toBeInstanceOf(Date)
})

it("does not let an admitted staff caller manufacture system dispatch evidence", async () => {
  const f = fixture()
  await expect(withStaffAuthorization({ actorId: "caller", permissions: ["admin.write"] }, () =>
    f.service.prepareRoleAlertAttempt("forged_key")
  )).rejects.toThrow(/Internal staff effect/)
  expect(f.execute).not.toHaveBeenCalled()
})
