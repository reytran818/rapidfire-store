import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import { assertStaffAuthorization, withExtraStaffPermission, withStaffAuthorization } from "../authorization"

// Review of access audit 9, finding 4. A shared-default write checks admin.write once in its handler; the gate admitted
// the request on admin.ui only. withExtraStaffPermission carries admin.write into every guarded transaction, so a
// demotion that commits between the handler's check and the settings write still refuses the write, in the same
// statement and under the same staff_owner_guard mutex as every other permission.

type FakeManager = Pick<SqlEntityManager, "execute"> & { statements: string[] }
const managerFor = (role: string | null): FakeManager => {
  const statements: string[] = []
  const execute = async (sql: string) => {
    statements.push(sql)
    if (sql.startsWith("update staff_owner_guard")) return []
    return [{ metadata: {}, role, invite_pending: false }]
  }
  return { statements, execute: execute as unknown as FakeManager["execute"] }
}

describe("withExtraStaffPermission", () => {
  const caller = { actorId: "user_1", actorType: "user" as const, permissions: ["admin.ui" as const] }

  it("refuses inside the transaction once the live role no longer holds the added permission", async () => {
    const demoted = managerFor("desk")
    await expect(withStaffAuthorization(caller, () =>
      withExtraStaffPermission("admin.write", () => assertStaffAuthorization(demoted)))).rejects.toThrow(/Staff access changed/)
    expect(demoted.statements[0]).toMatch(/^update staff_owner_guard/)
  })

  it("passes for a live role that holds it, and without it the admin.ui caller is unchanged", async () => {
    await expect(withStaffAuthorization(caller, () =>
      withExtraStaffPermission("admin.write", () => assertStaffAuthorization(managerFor("manager"))))).resolves.toBeUndefined()
    await expect(withStaffAuthorization(caller, () => assertStaffAuthorization(managerFor("desk")))).resolves.toBeUndefined()
  })

  it("adds nothing when there is no admitted caller (scripts, jobs)", async () => {
    const unused = managerFor("desk")
    await expect(withExtraStaffPermission("admin.write", () => assertStaffAuthorization(unused))).resolves.toBeUndefined()
    expect(unused.statements).toEqual([])
  })
})
