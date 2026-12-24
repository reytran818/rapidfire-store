jest.mock("../../../staff/role-lookup", () => ({ roleOf: jest.fn() }))
import { roleOf } from "../../../staff/role-lookup"
import { canReadAnalytics } from "../access"

beforeEach(() => jest.resetAllMocks())
it("refuses API keys and missing authentication without a role lookup", async () => {
  for (const auth_context of [undefined, { actor_type: "api-key", actor_id: "test-key" }, { actor_type: "user" }]) {
    expect(await canReadAnalytics({ auth_context } as never)).toBe(false)
  }
  expect(roleOf).not.toHaveBeenCalled()
})
it("asks the staff module for a fresh live owner/manager assignment", async () => {
  jest.mocked(roleOf).mockResolvedValue("owner")
  const scope = {} as never
  expect(await canReadAnalytics({ scope, auth_context: { actor_type: "user", actor_id: "test-user" } } as never)).toBe(
    true
  )
  expect(roleOf).toHaveBeenCalledWith(scope, "test-user", true)
  jest.mocked(roleOf).mockResolvedValue("legacy_full")
  expect(await canReadAnalytics({ scope, auth_context: { actor_type: "user", actor_id: "test-user" } } as never)).toBe(
    false
  )
})
it("does not authorize after a failed live-account check", async () => {
  jest.mocked(roleOf).mockRejectedValue(new Error("TEST deactivated account"))
  await expect(
    canReadAnalytics({ scope: {}, auth_context: { actor_type: "user", actor_id: "test-user" } } as never)
  ).rejects.toThrow("TEST deactivated")
})
