import { readFileSync } from "fs"
import { join } from "path"
import { roleCan } from "../../staff/roles"
import { matchRoute, requiredPermissions } from "../../staff/route-policy"

const allowed = (role: string, method: string, path: string) =>
  requiredPermissions(matchRoute(method, path), undefined).every((p) => roleCan(role, p, "full"))

describe("email campaign routes in the staff route policy", () => {
  it("documents the staff test as available while campaigns are off", () => {
    const route = readFileSync(join(__dirname, "../../../api/admin/email/campaigns/test/route.ts"), "utf8")
    expect(route).toContain("Works while campaigns are off")
    expect(route).not.toMatch(/Needs the campaigns switch on/i)
  })

  it.each(["/admin/email/campaigns/send", "/admin/email/campaigns/test", "/admin/email/campaigns/preview"])(
    "POST %s needs email.send: owner, manager and growth only",
    (path) => {
      expect(matchRoute("POST", path)?.permission).toBe("email.send")
      expect(allowed("owner", "POST", path)).toBe(true)
      expect(allowed("manager", "POST", path)).toBe(true)
      expect(allowed("growth", "POST", path)).toBe(true)
      for (const role of ["support", "fulfilment", "accountant", "integration"]) {
        expect(allowed(role, "POST", path)).toBe(false)
      }
    }
  )

  it("the audience count is an aggregate (no addresses), readable with marketing.stats", () => {
    expect(matchRoute("GET", "/admin/email/campaigns")?.permission).toBe("marketing.stats")
    expect(allowed("marketing", "GET", "/admin/email/campaigns")).toBe(true)
    for (const role of ["desk", "catalog"]) expect(allowed(role, "GET", "/admin/email/campaigns")).toBe(false)
  })

  it("the campaign send is named in the activity log", () => {
    expect(matchRoute("POST", "/admin/email/campaigns/send").policy?.action).toBe("email.campaign_sent")
  })

  it("the rest of /admin/email stays as before (settings read needs marketing.stats)", () => {
    expect(matchRoute("GET", "/admin/email/settings")?.permission).toBe("marketing.stats")
    expect(matchRoute("POST", "/admin/email/settings")?.permission).toBe("admin.write")
  })
})
