import { LEGACY_ROLE, permissionsFor, ROLES, type StaffRole } from "../../../lib/staff/roles"
import { isAllowListRole } from "../../../lib/staff/integration"
import { matchRoute } from "../../../lib/staff/route-policy"
import { ALLOW_LIST_ROLES, LANDING_CANDIDATES, PENDING_PATH, dashboardRefused, isLandingPath, landingFor, pendingReason, staffLookupForbidden, type StaffMeLike } from "../staff-landing"

const me = (role: string | null, unassigned: "full" | "read_only" = "read_only"): StaffMeLike => ({
  role,
  unassigned_access: unassigned,
  permissions: permissionsFor(role, unassigned),
})

describe("landingFor: where a signed-in staff member lands", () => {
  it("sends an account with no role to the calm pending page, from the default landing and from orders", () => {
    expect(landingFor(me(null), "/")).toEqual({ kind: "redirect", to: PENDING_PATH })
    expect(landingFor(me(null), "/orders")).toEqual({ kind: "redirect", to: PENDING_PATH })
    expect(landingFor(me(null), "/orders/")).toEqual({ kind: "redirect", to: PENDING_PATH })
  })

  it("sends the catalog role to products, the first page it can read", () => {
    expect(landingFor(me("catalog"), "/orders")).toEqual({ kind: "redirect", to: "/products" })
    expect(landingFor(me("catalog"), "/")).toEqual({ kind: "redirect", to: "/products" })
  })

  it.each(["support", "manager", "owner"])("leaves %s on orders", (role) => {
    expect(landingFor(me(role), "/orders")).toEqual({ kind: "stay" })
    expect(landingFor(me(role), "/")).toEqual({ kind: "stay" })
  })

  it("leaves legacy full-access accounts and the explicit full opt-out on orders", () => {
    expect(landingFor(me(LEGACY_ROLE), "/orders")).toEqual({ kind: "stay" })
    expect(landingFor(me(null, "full"), "/orders")).toEqual({ kind: "stay" })
  })

  it("never moves anyone off a page that is not the landing", () => {
    expect(landingFor(me(null), "/products")).toEqual({ kind: "stay" })
    expect(landingFor(me("catalog"), "/orders/order_123")).toEqual({ kind: "stay" })
    expect(landingFor(me(null), PENDING_PATH)).toEqual({ kind: "stay" })
    expect(landingFor(me(null), "/settings/profile")).toEqual({ kind: "stay" })
  })

  it("does nothing until the role is known", () => {
    expect(landingFor(undefined, "/orders")).toEqual({ kind: "stay" })
  })

  it("sends allow-list roles and unknown role keys to the pending page", () => {
    expect(landingFor(me("content"), "/orders")).toEqual({ kind: "redirect", to: PENDING_PATH })
    expect(landingFor(me("integration"), "/orders")).toEqual({ kind: "redirect", to: PENDING_PATH })
    expect(landingFor(me("retired_role"), "/orders")).toEqual({ kind: "redirect", to: PENDING_PATH })
  })

  it("lands every role on a page it can read, or on the pending page", () => {
    for (const role of ROLES as readonly StaffRole[]) {
      const decision = landingFor(me(role), "/orders")
      const permissions = permissionsFor(role)
      if (decision.kind === "stay") {
        expect(permissions).toContain("customers.view")
        continue
      }
      if (decision.to === PENDING_PATH) continue
      const candidate = LANDING_CANDIDATES.find((c) => c.path === decision.to)!
      expect(permissions).toContain(candidate.permission)
    }
  })
})

describe("staff landing rules match the server", () => {
  it("mirrors the gate's allow-list roles", () => {
    for (const role of ROLES) expect(ALLOW_LIST_ROLES.includes(role)).toBe(isAllowListRole(role))
  })

  it("only lands on pages whose main read needs the listed permission", () => {
    expect(matchRoute("GET", "/admin/orders").permission).toBe("customers.view")
    for (const candidate of LANDING_CANDIDATES) {
      expect(matchRoute("GET", `/admin${candidate.read}`).permission).toBe(candidate.permission)
    }
  })

  it("knows the landing paths", () => {
    expect(isLandingPath("/")).toBe(true)
    expect(isLandingPath("")).toBe(true)
    expect(isLandingPath("/orders")).toBe(true)
    expect(isLandingPath("/orders/abc")).toBe(false)
  })

  it("explains why the pending page shows", () => {
    expect(pendingReason(me(null))).toBe("no_role")
    expect(pendingReason(me("content"))).toBe("no_pages")
    expect(pendingReason(me("support"))).toBe(null)
    expect(pendingReason(me("catalog"))).toBe(null)
    expect(pendingReason(undefined)).toBe(null)
  })
})

describe("dashboardRefused: only a confirmed 403 on the own-account read", () => {
  // Missing admin.read does not prove a refusal: the owner approved own-account reads for every role (staff self-read,
  // 2026-12-04), so the sign-in note must follow the server's actual answer to GET /admin/users/me.
  it("is true only for a 403", () => {
    expect(dashboardRefused(403)).toBe(true)
  })

  it("is false for success, loading, 401, server errors and network failures", () => {
    for (const status of [200, 204, undefined, 401, 500, 502, 503, 0]) {
      expect(dashboardRefused(status)).toBe(false)
    }
  })
})

describe("a confirmed 403 on the staff lookup (the integration role)", () => {
  it("counts only a 403 as a refusal", () => {
    expect(staffLookupForbidden({ status: 403 })).toBe(true)
    for (const e of [{ status: 401 }, { status: 500 }, { status: 0 }, new Error("x"), null, undefined, "403"]) {
      expect(staffLookupForbidden(e)).toBe(false)
    }
  })

  it("moves to the pending page only from the two landing paths", () => {
    expect(landingFor(undefined, "/", true)).toEqual({ kind: "redirect", to: PENDING_PATH })
    expect(landingFor(undefined, "/orders", true)).toEqual({ kind: "redirect", to: PENDING_PATH })
    expect(landingFor(undefined, "/products", true)).toEqual({ kind: "stay" })
    expect(landingFor(undefined, "/settings/profile", true)).toEqual({ kind: "stay" })
    expect(pendingReason(undefined, true)).toBe("no_pages")
  })
})
