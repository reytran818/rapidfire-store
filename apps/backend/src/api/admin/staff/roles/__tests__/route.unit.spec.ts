import { GET } from "../route"
import { Modules } from "@medusajs/framework/utils"
import { staffService } from "../../../../../lib/staff/service"

jest.mock("../../../../../lib/staff/service", () => ({ staffService: jest.fn() }))

// 1,300 admin users: more than the old 500-user read. The list is paged; the summary counts cover all of them.
const users = Array.from({ length: 1300 }, (_, i) => ({
  id: `user_${String(i).padStart(4, "0")}`,
  email: `staff${String(i).padStart(4, "0")}@example.com`,
  first_name: null,
  last_name: null,
}))
const assignments = users
  .filter((_, i) => i % 2 === 0)
  .map((u, i) => ({ user_id: u.id, role: i % 4 === 0 ? "legacy_full" : "support", assigned_by: null, updated_at: null }))

const listUsers = jest.fn(async (_f: unknown, config: { skip?: number; take?: number }) =>
  users.slice(config?.skip ?? 0, (config?.skip ?? 0) + (config?.take ?? users.length))
)
const listStaffRoleAssignments = jest.fn(async (_f: unknown, config: { skip?: number; take?: number }) =>
  assignments.slice(config?.skip ?? 0, (config?.skip ?? 0) + (config?.take ?? assignments.length))
)

const scope = { resolve: (key: string) => (key === Modules.USER ? { listUsers } : undefined) }
const response = () => ({ json: jest.fn(), setHeader: jest.fn() })

describe("GET /admin/staff/roles", () => {
  beforeEach(() => {
    ;(staffService as jest.Mock).mockReturnValue({ listStaffRoleAssignments, pendingStaffAccount: async () => null })
  })

  it("returns one page of users with the total count", async () => {
    const res = response()
    await GET({ query: { limit: "20", offset: "1280" }, scope } as never, res as never)
    const body = res.json.mock.calls[0][0]
    expect(body.count).toBe(1300)
    expect(body.users).toHaveLength(20)
    expect(body.limit).toBe(20)
    expect(body.offset).toBe(1280)
    expect(body.users[0].role).toBeDefined()
  })

  it("summarises legacy and unassigned accounts over every user", async () => {
    const res = response()
    await GET({ query: {}, scope } as never, res as never)
    const summary = res.json.mock.calls[0][0].summary
    expect(summary.unassigned).toBe(650)
    expect(summary.legacy_full).toBe(163)
  })

  it("reads every assignment in batches of at most 500", async () => {
    const res = response()
    await GET({ query: {}, scope } as never, res as never)
    for (const [, config] of listStaffRoleAssignments.mock.calls) {
      expect((config as { take: number }).take).toBeLessThanOrEqual(500)
    }
  })
})
