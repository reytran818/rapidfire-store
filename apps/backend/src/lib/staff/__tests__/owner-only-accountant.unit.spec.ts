import { MANAGER_ASSIGNABLE_ROLES, OWNER_ONLY_ROLE_REASONS, ROLE_PERMISSIONS, inviteChangeRefusal, roleChangeRefusal, rolesAssignableBy } from "../roles"

// Owner question 73, answered 2026-12-05: the Read-only / accountant role carries costs.pay_view (what each person is
// paid), which a manager does not see, so only an owner may give it, change it or handle an invite for it.
const change = (actorRole: string | null, from: string | null, to: string | null) =>
  roleChangeRefusal({ actorId: "user_me", actorRole, targetUserId: "user_other", from, to })

describe("accountant is owner only (owner question 73)", () => {
  it("the accountant role carries pay and the manager role does not", () => {
    expect(ROLE_PERMISSIONS.accountant).toContain("costs.pay_view")
    expect(ROLE_PERMISSIONS.manager).not.toContain("costs.pay_view")
    expect(OWNER_ONLY_ROLE_REASONS.accountant).toMatch(/Only an owner can give the Read-only \/ accountant role/)
  })

  it("a manager cannot give accountant, with a plain reason", () => {
    expect(MANAGER_ASSIGNABLE_ROLES).not.toContain("accountant")
    expect(rolesAssignableBy("manager")).not.toContain("accountant")
    for (const from of [null, "support", "catalog"]) {
      expect(change("manager", from, "accountant")).toBe("Only an owner can give the Read-only / accountant role: it shows what each person is paid.")
    }
  })

  it("a manager cannot change an existing accountant's role (the assignment stays)", () => {
    for (const to of ["support", "catalog", null]) expect(change("manager", "accountant", to)).toMatch(/^Only an owner can change the role of a Read-only \/ accountant account/)
  })

  it("an owner (and legacy full access) can give, change and remove accountant", () => {
    for (const actor of ["owner", "legacy_full"]) {
      expect(change(actor, null, "accountant")).toBeNull()
      expect(change(actor, "support", "accountant")).toBeNull()
      expect(change(actor, "accountant", "catalog")).toBeNull()
      expect(change(actor, "accountant", null)).toBeNull()
    }
    expect(rolesAssignableBy("owner")).toContain("accountant")
  })

  it("a manager still gives every other role below manager", () => {
    for (const to of ["fulfilment", "support", "desk", "catalog", "marketing", "growth", "content"]) {
      expect(change("manager", null, to)).toBeNull()
      expect(change("manager", "support", to)).toBeNull()
      expect(inviteChangeRefusal("manager", to)).toBeNull()
    }
  })

  it("a manager cannot invite for accountant (nor resend or revoke such an invite); an owner can", () => {
    expect(inviteChangeRefusal("manager", "accountant")).toMatch(/^Only an owner can invite, resend or revoke an invite for the Read-only \/ accountant role/)
    expect(inviteChangeRefusal("owner", "accountant")).toBeNull()
  })
})
