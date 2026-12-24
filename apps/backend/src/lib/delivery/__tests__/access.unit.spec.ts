import { matchRoute, requiredPermissions } from "../../staff/route-policy"
import { roleCan } from "../../staff/roles"

function allowed(role: string, method: string, path: string) {
  return requiredPermissions(matchRoute(method, path), {}).every((p) =>
    roleCan(role, p, "read_only"),
  )
}
describe("delivery staff permissions", () => {
  it.each(["GET", "POST"])(
    "allows only owner and manager to %s settings",
    (method) => {
      for (const role of [
        "owner",
        "manager",
        "fulfilment",
        "support",
        "accountant",
        "integration",
      ]) {
        expect(allowed(role, method, "/admin/delivery/settings")).toBe(
          ["owner", "manager"].includes(role),
        )
      }
    },
  )
  it("allows dispatch through the existing fulfillment permission without granting settings", () => {
    expect(allowed("fulfilment", "GET", "/admin/deliveries")).toBe(true)
    expect(
      allowed("fulfilment", "POST", "/admin/deliveries/orders/order_a"),
    ).toBe(true)
    expect(allowed("support", "POST", "/admin/deliveries/orders/order_a")).toBe(
      false,
    )
  })
})
