import { matchRoute, requiredPermissions } from "../route-policy"
import { roleCan } from "../roles"
const can = (role: string, method: string, path: string, body = {}) => requiredPermissions(matchRoute(method, path), body).every(p => roleCan(role, p, "read_only"))
it("opens only the specific delivery read to support and keeps dispatch closed", () => {
  for (const method of ["GET", "HEAD"]) expect(can("support", method, "/admin/deliveries/orders/order_test")).toBe(true)
  for (const method of ["POST", "PATCH", "DELETE"]) expect(can("support", method, "/admin/deliveries/orders/order_test")).toBe(false)
  expect(can("support", "GET", "/admin/deliveries")).toBe(false)
  expect(can("support", "GET", "/admin/deliveries/settings")).toBe(false)
})
it("lets support propose but only the owner close proposals; direct resend stays closed", () => {
  expect(can("support", "POST", "/admin/staff/notes", { kind: "proposal" })).toBe(true)
  expect(can("support", "GET", "/admin/staff/notes?kind=proposal&open=1")).toBe(true)
  for (const role of ["support", "desk", "manager"]) expect(can(role, "POST", "/admin/staff/notes", { action: "close_proposal" })).toBe(false)
  expect(can("owner", "POST", "/admin/staff/notes", { action: "close_proposal" })).toBe(true)
  expect(can("support", "POST", "/admin/staff/customers/cus_test/claim-resend")).toBe(false)
})
