import {
  ESCALATION_ROLES,
  EXPLICIT_ROLE_ONLY,
  LEGACY_ROLE,
  PERMISSION_KEYS,
  ROLES,
  ROLE_PERMISSIONS,
  isEscalation,
  isStaffRole,
  permissionsFor,
  roleCan,
  unassignedAccessFrom,
} from "../roles"

describe("role matrix", () => {
  it("every role lists only known permissions", () => {
    for (const role of ROLES) {
      for (const p of ROLE_PERMISSIONS[role]) {
        expect(PERMISSION_KEYS).toContain(p)
      }
    }
  })

  it("only the owner can assign roles, change settings or export the log", () => {
    for (const role of ROLES) {
      const can = (p: Parameters<typeof roleCan>[1]) => roleCan(role, p, "full")
      expect(can("staff.manage")).toBe(role === "owner")
      expect(can("settings.edit")).toBe(role === "owner")
      expect(can("audit.export")).toBe(role === "owner")
    }
  })

  it("only owner and manager mark paid, change prices, adjust rewards or record payouts", () => {
    for (const p of ["payments.mark_paid", "payments.capture", "payments.refund", "prices.edit", "rewards.adjust", "affiliates.payout", "admin.write"] as const) {
      for (const role of ROLES) {
        expect(roleCan(role, p, "full")).toBe(role === "owner" || role === "manager")
      }
    }
  })

  it("fulfilment staff ship orders and write notes but touch no money", () => {
    expect(roleCan("fulfilment", "orders.fulfil", "full")).toBe(true)
    expect(roleCan("fulfilment", "orders.notes", "full")).toBe(true)
    expect(roleCan("fulfilment", "payments.mark_paid", "full")).toBe(false)
    expect(roleCan("fulfilment", "inventory.edit", "full")).toBe(false)
  })

  it("the accountant role changes nothing", () => {
    const writes = PERMISSION_KEYS.filter((p) => roleCan("accountant", p, "full"))
    // The split view keys preserve the accountant's previous reads, including costs.
    expect(writes.sort()).toEqual(["admin.read", "admin.ui", "affiliates.view", "audit.view", "buying.view", "catalog.view", "costs.pay_view", "costs.view", "customers.view", "inventory.history", "inventory.view", "lab.read", "listing.read", "marketing.view", "payments.view", "reports.view", "uploads.read"])
  })
})

describe("users without a role", () => {
  it("are read-only by default: ordinary screens, nothing else", () => {
    expect(unassignedAccessFrom({})).toBe("read_only")
    for (const p of PERMISSION_KEYS) {
      expect(roleCan(null, p)).toBe(["admin.read", "admin.ui", "inventory.view", "marketing.view", "catalog.view"].includes(p))
    }
    expect([...permissionsFor(null)].sort()).toEqual(["admin.read", "admin.ui", "catalog.view", "inventory.view", "marketing.view"])
  })

  it("only an explicit STAFF_UNASSIGNED_ACCESS=full gives them everything", () => {
    expect(unassignedAccessFrom({ STAFF_UNASSIGNED_ACCESS: "full" })).toBe("full")
    expect(unassignedAccessFrom({ STAFF_UNASSIGNED_ACCESS: "yes" })).toBe("read_only")
    // Except permissions only an explicitly assigned role holds (owner decision 2026-12-07, plugin status pages).
    for (const p of PERMISSION_KEYS) {
      expect({ p, ok: roleCan(null, p, "full") }).toEqual({ p, ok: !EXPLICIT_ROLE_ONLY.includes(p) })
    }
  })

  it("accounts that existed before the gate keep full access through the legacy pseudo-role", () => {
    for (const p of PERMISSION_KEYS) {
      expect({ p, ok: roleCan(LEGACY_ROLE, p, "read_only") }).toEqual({ p, ok: !EXPLICIT_ROLE_ONLY.includes(p) })
    }
    expect(EXPLICIT_ROLE_ONLY).toEqual(["payments.plugin_status_view"])
    expect(isStaffRole(LEGACY_ROLE)).toBe(false) // it cannot be assigned from the admin
  })

  it("an unknown role key fails closed: not even reads", () => {
    for (const p of PERMISSION_KEYS) {
      expect(roleCan("superuser", p, "full")).toBe(false)
      expect(roleCan("OWNER", p, "read_only")).toBe(false)
    }
  })
})

describe("role grants that alert staff", () => {
  it("owner and manager grants are escalations; lower roles and removals are not", () => {
    expect(ESCALATION_ROLES).toEqual(["owner", "manager"])
    expect(isEscalation(null, "owner")).toBe(true)
    expect(isEscalation("support", "manager")).toBe(true)
    expect(isEscalation("owner", "owner")).toBe(false)
    expect(isEscalation("owner", "support")).toBe(false)
    expect(isEscalation("manager", null)).toBe(false)
    expect(isEscalation(null, "bogus")).toBe(false)
  })
})

it("integration has no general admin read or write permissions", () => {
  expect(permissionsFor("integration")).toEqual(["reports.view"])
})

describe("unassigned accounts (a fresh invite) are read-only without personal or payment data", () => {
  it("keeps admin.ui and non-personal reads, refuses customers, payments, stock history, lab history and uploads", () => {
    const { roleCan } = jest.requireActual("../roles") as typeof import("../roles")
    for (const key of ["admin.read", "admin.ui", "catalog.view", "inventory.view", "marketing.view"] as const) expect(roleCan(null, key, "read_only")).toBe(true)
    for (const key of ["customers.view", "payments.view", "inventory.history", "lab.read", "uploads.read", "affiliates.manage", "orders.notes"] as const) expect(roleCan(null, key, "read_only")).toBe(false)
    expect(roleCan(null, "customers.view", "full")).toBe(true)
  })
})

describe("human-user-only permissions: never an API key (owner decision 2026-12-07, review fix 2)", () => {
  const roles = jest.requireActual("../roles") as typeof import("../roles")

  it("payments.plugin_status_view is the one human-user-only permission", () => {
    expect(roles.HUMAN_USER_ONLY).toEqual(["payments.plugin_status_view"])
  })

  it("an API key never holds it, whatever role it is assigned and in every unassigned mode", () => {
    for (const mode of ["full", "read_only"] as const) {
      for (const role of [...ROLES, LEGACY_ROLE, null, "unknown_role"]) {
        expect({ mode, role, ok: roles.actorCan("api-key", role, "payments.plugin_status_view", mode) }).toEqual({ mode, role, ok: false })
        expect(roles.permissionsForActor("api-key", role, mode)).not.toContain("payments.plugin_status_view")
      }
      expect(roles.actorCan(undefined, "owner", "payments.plugin_status_view", mode)).toBe(false)
    }
  })

  it("a human owner or manager still holds it; other humans do not", () => {
    for (const mode of ["full", "read_only"] as const) {
      expect(roles.actorCan("user", "owner", "payments.plugin_status_view", mode)).toBe(true)
      expect(roles.actorCan("user", "manager", "payments.plugin_status_view", mode)).toBe(true)
      expect(roles.permissionsForActor("user", "manager", mode)).toContain("payments.plugin_status_view")
      for (const role of [...ROLES.filter((r) => r !== "owner" && r !== "manager"), LEGACY_ROLE, null]) {
        expect(roles.actorCan("user", role, "payments.plugin_status_view", mode)).toBe(false)
      }
    }
  })

  it("every other permission is unchanged for keys and humans", () => {
    for (const mode of ["full", "read_only"] as const) {
      for (const role of [...ROLES, LEGACY_ROLE, null]) {
        for (const p of PERMISSION_KEYS.filter((k) => k !== "payments.plugin_status_view")) {
          const expected = roleCan(role, p, mode)
          expect({ role, p, ok: roles.actorCan("api-key", role, p, mode) }).toEqual({ role, p, ok: expected })
          expect({ role, p, ok: roles.actorCan("user", role, p, mode) }).toEqual({ role, p, ok: expected })
        }
        expect(roles.permissionsForActor("user", role, mode)).toEqual(permissionsFor(role, mode))
      }
    }
  })
})
