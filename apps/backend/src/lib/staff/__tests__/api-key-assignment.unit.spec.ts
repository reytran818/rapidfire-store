import { POST } from "../../../api/admin/staff/api-keys/[id]/role/route"
import assignStaffRole from "../../../scripts/assign-staff-role"

it("assigns from a signed-in owner and uses the committed audit instead of a second middleware row", async () => {
  const setApiKeyStaffRole = jest.fn(async () => ({ changed: true, before: null, entryId: "audit_test" }))
  const res = { locals: {} as Record<string, unknown>, json: jest.fn() }
  await POST({ scope: { resolve: () => ({ setApiKeyStaffRole }) }, auth_context: { actor_type: "user", actor_id: "user_owner" }, params: { id: "apk_test" }, body: { role: "integration" } } as never, res as never)
  expect(setApiKeyStaffRole).toHaveBeenCalledWith("apk_test", "integration", "user_owner")
  expect(res.locals.staffAudit).toEqual({ committedEntryId: "audit_test" })
})

it("refuses assignment by a secret key, even an unassigned key with legacy access", async () => {
  await expect(POST({ auth_context: { actor_type: "api-key", actor_id: "apk_test" } } as never, {} as never)).rejects.toMatchObject({ type: "forbidden" })
})

it("routes CLI key assignments through the owner-checked atomic service without reading users", async () => {
  const setApiKeyStaffRole = jest.fn(async () => ({ changed: true, before: null, entryId: "audit_test" }))
  const log = jest.spyOn(console, "log").mockImplementation(() => undefined)
  try {
    await assignStaffRole({ container: { resolve: () => ({ setApiKeyStaffRole }) }, args: ["--api-key=apk_test", "--role=integration", "--actor=user_owner"] } as never)
    expect(setApiKeyStaffRole).toHaveBeenCalledWith("apk_test", "integration", "user_owner")
    await expect(assignStaffRole({ container: { resolve: () => ({ setApiKeyStaffRole }) }, args: ["--api-key=apk_test", "--role=integration"] } as never)).rejects.toMatchObject({ type: "invalid_data" })
  } finally { log.mockRestore() }
})
