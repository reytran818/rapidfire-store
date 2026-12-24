import { roleCan, type StaffRole } from "../../staff/roles"
import { matchRoute, requiredPermissions } from "../../staff/route-policy"

// Who may do what on the shipping accounts routes: owner/manager edit accounts and move customers; packers
// (fulfilment) assign orders; support, desk and the accountant only read; nobody without customer access reads.
const allowed = (role: StaffRole, method: string, path: string) => {
  const match = matchRoute(method, path)
  expect(match.policy).toBeTruthy()
  return requiredPermissions(match, {}).every((p) => roleCan(role, p, "read_only"))
}

describe("shipping accounts permissions", () => {
  const read = ["/admin/shipping-accounts", "/admin/shipping-accounts/accounts/shpacc_1", "/admin/shipping-accounts/mixed", "/admin/shipping-accounts/search", "/admin/shipping-accounts/orders/order_1", "/admin/shipping-accounts/customers/cus_1"]

  it.each(["owner", "manager", "fulfilment", "support", "desk", "accountant"] as StaffRole[])("%s can read every screen", (role) => {
    for (const path of read) expect(allowed(role, "GET", path)).toBe(true)
  })

  it.each(["catalog", "marketing", "growth", "integration", "content"] as StaffRole[])("%s cannot read them (no customer access)", (role) => {
    for (const path of read) expect(allowed(role, "GET", path)).toBe(false)
  })

  it("lets packers, managers and owners assign an order, but not support, desk or the accountant", () => {
    const path = "/admin/shipping-accounts/orders/order_1"
    expect(matchRoute("POST", path).policy?.action).toBe("shipping_account.order_assigned")
    for (const role of ["owner", "manager", "fulfilment"] as StaffRole[]) expect(allowed(role, "POST", path)).toBe(true)
    for (const role of ["support", "desk", "accountant", "catalog"] as StaffRole[]) expect(allowed(role, "POST", path)).toBe(false)
  })

  it("repairing links is open to whoever may assign, and logged", () => {
    const path = "/admin/shipping-accounts/repair-links"
    expect(matchRoute("POST", path).policy?.action).toBe("shipping_account.links_repaired")
    for (const role of ["owner", "manager", "fulfilment"] as StaffRole[]) expect(allowed(role, "POST", path)).toBe(true)
    for (const role of ["support", "desk", "accountant", "catalog"] as StaffRole[]) expect(allowed(role, "POST", path)).toBe(false)
  })

  it.each([
    ["POST", "/admin/shipping-accounts", "shipping_account.created"],
    ["POST", "/admin/shipping-accounts/accounts/shpacc_1", "shipping_account.updated"],
    ["POST", "/admin/shipping-accounts/reassign", "shipping_account.customer_reassigned"],
  ])("only owner and manager may %s %s", (method, path, action) => {
    expect(matchRoute(method, path).policy?.action).toBe(action)
    for (const role of ["owner", "manager"] as StaffRole[]) expect(allowed(role, method, path)).toBe(true)
    for (const role of ["fulfilment", "support", "desk", "accountant", "catalog"] as StaffRole[]) expect(allowed(role, method, path)).toBe(false)
  })

  it("the CSV export needs customer access and reports", () => {
    const path = "/admin/shipping-accounts/export"
    for (const role of ["owner", "manager", "accountant"] as StaffRole[]) expect(allowed(role, "GET", path)).toBe(true)
    for (const role of ["fulfilment", "support", "desk"] as StaffRole[]) expect(allowed(role, "GET", path)).toBe(false)
  })

  it("an account with no role reads nothing here", () => {
    const match = matchRoute("GET", "/admin/shipping-accounts")
    expect(requiredPermissions(match, {}).every((p) => roleCan(null, p, "read_only"))).toBe(false)
  })
})
