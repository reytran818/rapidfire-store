import { staffGate } from "../gate"
import { roleOf } from "../role-lookup"

// The lookup authorizes from ONE read (staffAccessSnapshot: one SQL statement) and caches nothing (review
// staff-access-owner-4). The timing and cache-lifetime tests that used to live here covered the old three-read,
// cached lookup; they no longer apply because there is no observation to age.

afterEach(() => jest.restoreAllMocks())

type Snapshot = { live: boolean; deactivated: boolean; invite: "pending" | "completed" | null; role: string | null }

function scopeWith(snapshot: (userId: string) => Promise<Snapshot>, extra: Record<string, unknown> = {}) {
  const staffAccessSnapshot = jest.fn(snapshot)
  const listUsers = jest.fn(async () => { throw new Error("liveness must come from the snapshot") })
  const listStaffRoleAssignments = jest.fn(async () => { throw new Error("the role must come from the snapshot") })
  const pendingStaffAccount = jest.fn(async () => { throw new Error("acceptance state must come from the snapshot") })
  const settlePendingStaffAccount = jest.fn(async () => undefined)
  const staff = { staffAccessSnapshot, listStaffRoleAssignments, pendingStaffAccount, settlePendingStaffAccount, ...extra }
  const scope = { resolve: (key: string) => key === "user" ? { listUsers } : key === "staff" ? staff : { error: () => undefined } }
  return { scope, staff, staffAccessSnapshot, listUsers, listStaffRoleAssignments, pendingStaffAccount, settlePendingStaffAccount }
}

const live = (role: string | null, invite: Snapshot["invite"] = null): Snapshot => ({ live: true, deactivated: false, invite, role })

it("authorizes from exactly one snapshot read per lookup, never separate user, acceptance or role reads", async () => {
  const s = scopeWith(async () => live("owner"))
  expect(await roleOf(s.scope as never, "user_1")).toBe("owner")
  expect(s.staffAccessSnapshot).toHaveBeenCalledTimes(1)
  expect(s.listUsers).not.toHaveBeenCalled()
  expect(s.listStaffRoleAssignments).not.toHaveBeenCalled()
  expect(s.pendingStaffAccount).not.toHaveBeenCalled()
})

it("caches nothing: a role change made by another process is seen on the very next lookup", async () => {
  let role: string | null = "owner"
  const s = scopeWith(async () => live(role))
  expect(await roleOf(s.scope as never, "user_1")).toBe("owner")
  role = "support"
  expect(await roleOf(s.scope as never, "user_1")).toBe("support")
  role = null
  expect(await roleOf(s.scope as never, "user_1")).toBeNull()
  expect(s.staffAccessSnapshot).toHaveBeenCalledTimes(3)
})

it.each([
  ["a deleted account", { live: false, deactivated: false, invite: null, role: "owner" }],
  ["a deactivated account", { live: true, deactivated: true, invite: null, role: "owner" }],
  ["a pending account with a role row", { live: true, deactivated: false, invite: "pending", role: "catalog" }],
  ["a pending account without a role row", { live: true, deactivated: false, invite: "pending", role: null }],
] as const)("refuses %s with 401", async (_name, snapshot) => {
  const s = scopeWith(async () => snapshot as Snapshot)
  await expect(roleOf(s.scope as never, "user_1")).rejects.toMatchObject({ type: "unauthorized" })
})

it("a completed acceptance returns the role read in the same snapshot and reconciles the leftover row", async () => {
  const s = scopeWith(async () => live("catalog", "completed"))
  expect(await roleOf(s.scope as never, "user_1")).toBe("catalog")
  expect(s.settlePendingStaffAccount).toHaveBeenCalledWith("user_1")
})

it("a failing cleanup does not change the decision", async () => {
  const s = scopeWith(async () => live("catalog", "completed"), { settlePendingStaffAccount: jest.fn(async () => { throw new Error("down") }) })
  expect(await roleOf(s.scope as never, "user_1")).toBe("catalog")
})

it.each([
  ["the read fails", async () => { throw new Error("connection reset") }],
  ["the read returns nothing", async () => undefined],
  ["the acceptance state is unknown", async () => ({ live: true, deactivated: false, invite: "maybe", role: null })],
  ["the role is malformed", async () => ({ live: true, deactivated: false, invite: null, role: 7 })],
  ["liveness is missing", async () => ({ deactivated: false, invite: null, role: null })],
])("fails closed with 401 when %s (never unassigned access)", async (_name, snapshot) => {
  const s = scopeWith(snapshot as never)
  await expect(roleOf(s.scope as never, "user_1")).rejects.toMatchObject({ type: "unauthorized" })
})

it("fails closed when the staff module offers no snapshot", async () => {
  const scope = { resolve: (key: string) => key === "staff" ? { listStaffRoleAssignments: async () => [] } : {} }
  await expect(roleOf(scope as never, "user_1")).rejects.toMatchObject({ type: "unauthorized" })
})

it.each(["/admin/orders", "/admin/customers", "/admin/staff/me", "/admin/users/user_1"])("immediately denies a DEACTIVATED account's issued token on %s", async (url) => {
  let deactivated = false
  const s = scopeWith(async () => ({ live: true, deactivated, invite: null, role: "owner" }))
  expect(await roleOf(s.scope as never, "user_1")).toBe("owner")
  deactivated = true
  const next = jest.fn()
  await staffGate({ method: "GET", originalUrl: url, url, scope: s.scope, auth_context: { actor_id: "user_1", actor_type: "user" } } as never, {} as never, next)
  expect(next).toHaveBeenCalledWith(expect.objectContaining({ type: "unauthorized" }))
})

it.each(["read_only", "full"])("a GET whose snapshot cannot be read is refused, not unassigned, under %s access", async (mode) => {
  const original = process.env.STAFF_UNASSIGNED_ACCESS
  if (mode === "full") process.env.STAFF_UNASSIGNED_ACCESS = "full"
  else delete process.env.STAFF_UNASSIGNED_ACCESS
  try {
    const s = scopeWith(async () => { throw new Error("timeout") })
    const next = jest.fn()
    await staffGate({ method: "GET", originalUrl: "/admin/stores", url: "/admin/stores", scope: s.scope, auth_context: { actor_id: "user_1", actor_type: "user" } } as never, {} as never, next)
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ type: "unauthorized" }))
  } finally {
    if (original === undefined) delete process.env.STAFF_UNASSIGNED_ACCESS
    else process.env.STAFF_UNASSIGNED_ACCESS = original
  }
})
