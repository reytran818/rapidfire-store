import { roleCan } from "../../staff/roles"
import { matchRoute, requiredPermissions } from "../../staff/route-policy"

const allowed = (method: string, path: string) => requiredPermissions(matchRoute(method, path), {}).every((p) => roleCan("growth", p))
it("allows growth to send screened campaigns and read results, without changing money or settings", () => {
  for (const path of ["/admin/email/campaigns/preview", "/admin/email/campaigns/test", "/admin/email/campaigns/send"]) expect(allowed("POST", path)).toBe(true)
  for (const path of ["/admin/email/campaigns", "/admin/email/campaigns/results", "/admin/email/settings", "/admin/abandoned-carts", "/admin/deals-fees/impact"]) expect(allowed("GET", path)).toBe(true)
  for (const path of ["/admin/email/settings", "/admin/deals-fees/settings", "/admin/loyalty/settings", "/admin/payments/pay_test/refund", "/admin/staff/roles/user_test", "/admin/email/log/noti_test/retry"]) expect(allowed("POST", path)).toBe(false)
  for (const path of ["/admin/exports/customers", "/admin/exports/audience", "/admin/customers", "/admin/payments", "/admin/orders"]) expect(allowed("GET", path)).toBe(false)
  expect(roleCan("marketing", "email.send" as never)).toBe(false)
})
it("permits support to read address-free email status", () => {
  const match = matchRoute("GET", "/admin/staff/customers/cus_test/email-status")
  expect(match.permission).toBe("customers.view")
  expect(requiredPermissions(match, {}).every((p) => roleCan("support", p))).toBe(true)
})
