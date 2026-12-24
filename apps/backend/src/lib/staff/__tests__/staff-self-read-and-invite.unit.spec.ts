// Owner decisions 2026-12-04: (1) every role reads its OWN account (/admin/users/me, /admin/staff/me) and nothing
// else; (2) managers invite staff and give roles below manager. These tests fail if either change widens further.
import { allowListCanRequest } from "../integration"
import { matchRoute } from "../route-policy"
import {
  AGENT_ROLES, LEGACY_ROLE, MANAGER_ASSIGNABLE_ROLES, NEVER_FOR_AGENT_ROLES, ROLES, ROLE_PERMISSIONS,
  inviteChangeRefusal, roleCan, roleChangeRefusal, rolesAssignableBy,
} from "../roles"
import { decide, type Actor } from "./role-matrix"

const ME = "user_01MANAGERAAAAAAAAAAAAAAAA"
const OTHER = "user_01OTHERBBBBBBBBBBBBBBBBB"
const actor = (role: string | null): Actor => ({ name: String(role), role, unassigned: "read_only" })
const can = (role: string | null, method: string, path: string, body: unknown = {}) => decide(actor(role), method, path, body)
const EVERY_ACTOR: Array<string | null> = [...ROLES, null, LEGACY_ROLE, "superuser"]

describe("self-read: every role reads its own account", () => {
  it.each(EVERY_ACTOR.map((r) => [String(r), r]))("%s may GET /admin/users/me and /admin/staff/me", (_name, role) => {
    for (const method of ["GET"]) {
      expect(`${role} ${can(role, method, "/admin/users/me")}`).toBe(`${role} true`)
      expect(`${role} ${can(role, method, "/admin/staff/me")}`).toBe(`${role} true`)
    }
  })

  it("the integration allow-list adds only the caller's own staff record", () => {
    expect(allowListCanRequest("integration", "GET", "/admin/staff/me")).toBe(true)
    expect(allowListCanRequest("integration", "GET", "/admin/users/me")).toBe(true)
    for (const url of ["/admin/users", `/admin/users/${OTHER}`, "/admin/staff/roles", "/admin/staff/invites", "/admin/staff/me/extra", "/admin/users/me/extra"]) {
      expect(`${url} ${allowListCanRequest("integration", "GET", url)}`).toBe(`${url} false`)
    }
    for (const method of ["POST", "DELETE", "PATCH", "PUT"]) {
      expect(allowListCanRequest("integration", method, "/admin/staff/me")).toBe(false)
      expect(allowListCanRequest("integration", method, "/admin/users/me")).toBe(false)
    }
  })

  it("is a narrow rule, not admin.read: agent roles still never hold admin.read or reach another user's record or the user list", () => {
    for (const role of AGENT_ROLES) {
      expect(ROLE_PERMISSIONS[role]).not.toContain("admin.read")
      for (const path of ["/admin/users", `/admin/users/${OTHER}`, "/admin/staff/roles", "/admin/staff/invites", "/admin/invites"]) {
        expect(`${role} ${path} ${can(role, "GET", path)}`).toBe(`${role} ${path} false`)
      }
    }
    for (const role of ["growth", "content", "integration", null, "superuser"]) {
      for (const path of ["/admin/users", `/admin/users/${OTHER}`]) {
        expect(`${role} ${path} ${can(role, "GET", path)}`).toBe(`${role} ${path} false`)
      }
    }
  })

  it("adds no write: changing a user record (own or other) still needs settings.edit", () => {
    for (const role of ROLES.filter((r) => r !== "owner")) {
      for (const method of ["POST", "DELETE"]) {
        expect(`${role} ${method} ${can(role, method, "/admin/users/me")}`).toBe(`${role} ${method} false`)
        expect(`${role} ${method} ${can(role, method, `/admin/users/${OTHER}`)}`).toBe(`${role} ${method} false`)
      }
    }
    expect(matchRoute("GET", "/admin/users/me").permission).toBeNull()
    expect(matchRoute("POST", "/admin/users/me").permission).toBe("settings.edit")
  })
})

describe("managers create staff", () => {
  it("staff.invite belongs to owner and manager only; staff.manage stays owner only", () => {
    const holders = ROLES.filter((r) => roleCan(r, "staff.invite", "read_only"))
    expect(holders.sort()).toEqual(["manager", "owner"])
    expect(ROLES.filter((r) => roleCan(r, "staff.manage", "read_only"))).toEqual(["owner"])
    expect(roleCan(null, "staff.invite", "read_only")).toBe(false)
    expect(roleCan("superuser", "staff.invite", "read_only")).toBe(false)
  })

  it("agent roles can never hold staff.invite", () => {
    expect(NEVER_FOR_AGENT_ROLES).toContain("staff.invite")
    expect(NEVER_FOR_AGENT_ROLES).toContain("staff.manage")
    for (const role of AGENT_ROLES) {
      for (const p of NEVER_FOR_AGENT_ROLES) expect(ROLE_PERMISSIONS[role]).not.toContain(p)
    }
  })

  it("managers may assign exactly the roles below manager, except accountant (owner question 73: owner only)", () => {
    expect([...MANAGER_ASSIGNABLE_ROLES].sort()).toEqual(["catalog", "content", "desk", "fulfilment", "growth", "marketing", "support"])
    expect(rolesAssignableBy("manager")).toEqual(MANAGER_ASSIGNABLE_ROLES)
    expect(rolesAssignableBy("owner")).toEqual(ROLES)
    expect(rolesAssignableBy(LEGACY_ROLE)).toEqual(ROLES)
    for (const role of ["fulfilment", "support", "accountant", "desk", "catalog", "marketing", "growth", "content", "integration", null, "superuser"]) {
      expect(rolesAssignableBy(role)).toEqual([])
    }
  })

  it("the invite and role routes need staff.invite; API key roles, notes review and the rest of /admin/staff stay staff.manage", () => {
    expect(matchRoute("GET", "/admin/staff/roles").permission).toBe("staff.invite")
    expect(matchRoute("POST", `/admin/staff/roles/${OTHER}`).permission).toBe("staff.invite")
    expect(matchRoute("GET", "/admin/staff/invites").permission).toBe("staff.invite")
    expect(matchRoute("POST", "/admin/staff/invites").permission).toBe("staff.invite")
    expect(matchRoute("POST", "/admin/staff/invites/invite_01ABCDEFGHJK/resend").permission).toBe("staff.invite")
    expect(matchRoute("DELETE", "/admin/staff/invites/invite_01ABCDEFGHJK").permission).toBe("staff.invite")
    expect(matchRoute("POST", "/admin/staff/api-keys/apk_01ABCDEFGHJK/role").permission).toBe("staff.manage")
    expect(matchRoute("POST", "/admin/staff/something-new").permission).toBe("staff.manage")
    // Core invite routes, user edits and deletion stay owner only (settings.edit): a manager cannot bypass the role check.
    for (const [method, path] of [["POST", "/admin/invites"], ["POST", "/admin/invites/invite_01ABCDEFGHJK/resend"], ["DELETE", "/admin/invites/invite_01ABCDEFGHJK"], ["GET", "/admin/invites"], ["DELETE", `/admin/users/${OTHER}`], ["POST", `/admin/users/${OTHER}`], ["POST", "/admin/stores/store_01ABCDEFGH"]]) {
      expect(`${method} ${path} ${can("manager", method, path)}`).toBe(`${method} ${path} false`)
    }
    for (const role of ["fulfilment", "support", "accountant", "desk", "catalog", "marketing", "growth", "content", "integration", null]) {
      for (const [method, path] of [["GET", "/admin/staff/invites"], ["POST", "/admin/staff/invites"], ["POST", `/admin/staff/roles/${OTHER}`], ["GET", "/admin/staff/roles"]]) {
        expect(`${role} ${method} ${path} ${can(role, method, path)}`).toBe(`${role} ${method} ${path} false`)
      }
    }
  })
})

describe("role change authority (decided inside the role transaction)", () => {
  const change = (actorRole: string | null, from: string | null, to: string | null, target = OTHER) =>
    roleChangeRefusal({ actorId: ME, actorRole, targetUserId: target, from, to })

  it("a manager may give a role below manager to a new or below-manager account", () => {
    for (const to of MANAGER_ASSIGNABLE_ROLES) {
      expect(change("manager", null, to)).toBeNull()
      expect(change("manager", "support", to)).toBeNull()
    }
  })

  it("FAILS if a manager can create or assign owner or manager", () => {
    for (const to of ["owner", "manager"]) {
      for (const from of [null, "support", "catalog"]) expect(change("manager", from, to)).toMatch(/owner/i)
    }
  })

  it("FAILS if a manager can change or remove an owner, manager, legacy or integration account", () => {
    for (const from of ["owner", "manager", LEGACY_ROLE, "integration", "accountant", "superuser"]) {
      for (const to of [...MANAGER_ASSIGNABLE_ROLES, null]) expect(change("manager", from, to)).not.toBeNull()
    }
  })

  it("FAILS if a manager can change their own role", () => {
    expect(change("manager", "manager", "support", ME)).toMatch(/own role/)
    expect(change("manager", null, "support", ME)).toMatch(/own role/)
  })

  it("a manager cannot remove a role (no role reopens reads some roles lack); an owner can", () => {
    expect(change("manager", "support", null)).toMatch(/owner/i)
    expect(change("owner", "support", null)).toBeNull()
  })

  it("an owner (or legacy full access) keeps every change; the database still keeps one owner", () => {
    for (const to of [...ROLES, null]) {
      expect(change("owner", "manager", to)).toBeNull()
      expect(change(LEGACY_ROLE, "owner", to)).toBeNull()
    }
  })

  it("every other role, no role and an unknown role are refused", () => {
    for (const actorRole of ["fulfilment", "support", "accountant", "desk", "catalog", "marketing", "growth", "content", "integration", null, "superuser"]) {
      expect(change(actorRole, null, "support")).not.toBeNull()
    }
  })

  it("an unchanged role is never refused (idempotent retry)", () => {
    expect(change("manager", "owner", "owner")).toBeNull()
  })
})

describe("invite authority", () => {
  it("a manager may create, resend or revoke only invites for roles below manager", () => {
    for (const role of MANAGER_ASSIGNABLE_ROLES) expect(inviteChangeRefusal("manager", role)).toBeNull()
    for (const role of ["owner", "manager", "integration", "accountant", null, "superuser"]) expect(inviteChangeRefusal("manager", role)).not.toBeNull()
  })

  it("an owner may handle every invite, including ones with no role", () => {
    for (const role of [...ROLES, null]) expect(inviteChangeRefusal("owner", role)).toBeNull()
  })

  it("nobody else may handle invites", () => {
    for (const actorRole of ["fulfilment", "support", "accountant", "desk", "catalog", "marketing", "growth", "content", "integration", null]) {
      expect(inviteChangeRefusal(actorRole, "support")).not.toBeNull()
    }
  })
})
