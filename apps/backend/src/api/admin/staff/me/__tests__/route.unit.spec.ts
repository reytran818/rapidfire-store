import { GET } from "../route"
import { roleOf } from "../../../../../lib/staff/role-lookup"
import { staffService } from "../../../../../lib/staff/service"

jest.mock("../../../../../lib/staff/role-lookup", () => ({ roleOf: jest.fn() }))
jest.mock("../../../../../lib/staff/service", () => ({ staffService: jest.fn() }))

const response = () => ({ json: jest.fn() })

describe("GET /admin/staff/me answers only for the caller", () => {
  beforeEach(() => {
    ;(roleOf as jest.Mock).mockImplementation(async (_scope: unknown, id: string) => (id === "user_catalog" ? "catalog" : "owner"))
  })

  it("reads the role of the signed-in user, ignoring any user id in the query or body", async () => {
    const res = response()
    await GET({ auth_context: { actor_type: "user", actor_id: "user_catalog" }, query: { user_id: "user_owner" }, params: { id: "user_owner" }, body: { user_id: "user_owner" }, scope: {} } as never, res as never)
    expect(roleOf).toHaveBeenCalledTimes(1)
    expect((roleOf as jest.Mock).mock.calls[0][1]).toBe("user_catalog")
    const body = res.json.mock.calls[0][0]
    expect(body.user_id).toBe("user_catalog")
    expect(body.role).toBe("catalog")
    expect(body.permissions).toContain("catalog.view")
    expect(body.permissions).not.toContain("admin.read")
    expect(body.permissions).not.toContain("staff.invite")
  })

  it("an API key reads its own assigned role", async () => {
    const listStaffApiKeyRoles = jest.fn(async () => [{ role: "integration" }])
    ;(staffService as jest.Mock).mockReturnValue({ listStaffApiKeyRoles })
    const res = response()
    await GET({ auth_context: { actor_type: "api-key", actor_id: "apk_1" }, query: {}, scope: {} } as never, res as never)
    expect(listStaffApiKeyRoles).toHaveBeenCalledWith({ api_key_id: "apk_1" }, { take: 1 })
    const body = res.json.mock.calls[0][0]
    expect(body.user_id).toBeNull()
    expect(body.role).toBe("integration")
    expect(body.permissions).toEqual(["reports.view"])
  })
})
