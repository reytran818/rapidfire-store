import { roleCan } from "../../staff/roles"
import { matchRoute, requiredPermissions } from "../../staff/route-policy"

const allowed = (role: string, path: string) => requiredPermissions(matchRoute("GET", path), undefined).every((p) => roleCan(role, p, "full"))

describe("customer and order exports hold personal data", () => {
  it.each(["/admin/exports/customers", "/admin/exports/orders", "/admin/exports/audience"])("%s: owner and manager only", (path) => {
    expect(allowed("owner", path)).toBe(true)
    expect(allowed("manager", path)).toBe(true)
    expect(allowed("accountant", path)).toBe(false)
    expect(allowed("fulfilment", path)).toBe(false)
    expect(allowed("support", path)).toBe(false)
  })
  it("the accountant still sees the sales reports and their CSVs (no personal data)", () => {
    expect(allowed("accountant", "/admin/reports/dashboard")).toBe(true)
    expect(allowed("accountant", "/admin/reports/sales/csv")).toBe(true)
  })
})
