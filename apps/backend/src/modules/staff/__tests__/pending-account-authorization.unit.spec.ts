// Review staff-access-owner-2 (finding 1): transaction authorization refuses an account whose invite acceptance is
// pending, for every route including a self-edit that needs no permission. The state is read from the staff module's
// own table in the same statement as the role (never from user metadata, which the account can edit).
import { MedusaError } from "@medusajs/framework/utils"
import { assertStaffAuthorization, withStaffAuthorization } from "../authorization"

function manager(row: Record<string, unknown> | undefined) {
  const sql: string[] = []
  return {
    sql,
    execute: async (query: string) => {
      sql.push(query)
      return query.startsWith("update staff_owner_guard") ? [] : row ? [row] : []
    },
  }
}

describe("transaction authorization and pending invite acceptance", () => {
  it("refuses a pending account with no required permission (self-edit), whatever its role", async () => {
    for (const role of [null, "catalog", "owner"]) {
      const m = manager({ metadata: {}, role, invite_pending: true })
      await expect(withStaffAuthorization({ actorId: "user_x", actorType: "user", permissions: [] }, () => assertStaffAuthorization(m as never)))
        .rejects.toMatchObject({ type: MedusaError.Types.UNAUTHORIZED })
    }
  })

  it("reads the pending state from staff_pending_account, not from user metadata", async () => {
    const m = manager({ metadata: { staff_invite_pending: "forged" }, role: "catalog", invite_pending: false })
    await withStaffAuthorization({ actorId: "user_x", actorType: "user", permissions: [] }, () => assertStaffAuthorization(m as never))
    const lookup = m.sql.find((q) => q.includes("from \"user\" u"))!
    expect(lookup).toMatch(/staff_pending_account p where p\.user_id = u\.id and p\.completed_at is null/)
  })

  it("a completed or absent acceptance keeps today's behaviour", async () => {
    const m = manager({ metadata: {}, role: null, invite_pending: false })
    await expect(withStaffAuthorization({ actorId: "user_x", actorType: "user", permissions: [] }, () => assertStaffAuthorization(m as never))).resolves.toBeUndefined()
  })
})
