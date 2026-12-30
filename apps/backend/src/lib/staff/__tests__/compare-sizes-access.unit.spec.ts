import { decide, type Actor } from "./role-matrix"

const PATH = "/admin/deals-fees/compare-sizes"
const actor = (role: string | null, unassigned: Actor["unassigned"] = "read_only"): Actor => ({ name: String(role), role, unassigned })

describe("Compare sizes setting access", () => {
  it("is closed to an account with no role", () => {
    expect(decide(actor(null), "GET", PATH, undefined)).toBe(false)
    expect(decide(actor(null), "POST", PATH, {})).toBe(false)
  })

  it.each(["owner", "manager", "marketing", "growth", "legacy_full"])("%s may read it", (role) => {
    expect(decide(actor(role), "GET", PATH, undefined)).toBe(true)
  })

  it.each(["fulfilment", "support", "accountant", "desk", "catalog", "integration", "content", "superuser"])("%s may not read it", (role) => {
    expect(decide(actor(role), "GET", PATH, undefined)).toBe(false)
  })

  it.each(["owner", "manager", "legacy_full"])("%s may change it", (role) => {
    expect(decide(actor(role), "POST", PATH, { enabled: true, minimum_cents: 100 })).toBe(true)
  })

  it.each(["marketing", "growth", "fulfilment", "support", "accountant", "desk", "catalog"])("%s may not change it", (role) => {
    expect(decide(actor(role), "POST", PATH, { enabled: true, minimum_cents: 100 })).toBe(false)
  })
})
