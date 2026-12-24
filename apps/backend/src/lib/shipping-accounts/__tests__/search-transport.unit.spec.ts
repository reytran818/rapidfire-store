import * as searchRoute from "../../../api/admin/shipping-accounts/search/route"
import { searchShippingPeople } from "../../../admin/lib/shipping-accounts-api"
import { skipsAudit } from "../../staff/gate"
import { roleCan, type StaffRole } from "../../staff/roles"
import { matchRoute, requiredPermissions } from "../../staff/route-policy"

// Review finding 1: a typed email or phone must never be in a URL (the HTTP logger records URLs) nor in the activity log.
describe("shipping account customer search transport", () => {
  afterEach(() => jest.restoreAllMocks())

  it("the admin sends the query in a POST body, never in the URL", async () => {
    const fetchMock = jest.fn(async (..._args: unknown[]) => ({ ok: true, json: async () => ({ people: [] }) }))
    ;(globalThis as { fetch: unknown }).fetch = fetchMock
    await searchShippingPeople("buyer@example.com")
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("/admin/shipping-accounts/search")
    expect(url).not.toContain("example")
    expect(init.method).toBe("POST")
    expect(JSON.parse(String(init.body))).toEqual({ q: "buyer@example.com" })
  })

  it("the server route answers POST only (a GET with ?q= has no handler)", () => {
    expect(typeof (searchRoute as Record<string, unknown>).POST).toBe("function")
    expect((searchRoute as Record<string, unknown>).GET).toBeUndefined()
  })

  it("is an explicit read: customers.view, no write permission, never audited", () => {
    const match = matchRoute("POST", "/admin/shipping-accounts/search")
    expect(match.policy?.permission).toBe("customers.view")
    expect(requiredPermissions(match, {})).toEqual(["customers.view"])
    for (const role of ["owner", "manager", "fulfilment", "support", "desk", "accountant"] as StaffRole[]) {
      expect(requiredPermissions(match, {}).every((p) => roleCan(role, p, "read_only"))).toBe(true)
    }
    for (const role of ["catalog", "marketing", "integration", "content"] as StaffRole[]) {
      expect(requiredPermissions(match, {}).every((p) => roleCan(role, p, "read_only"))).toBe(false)
    }
    expect(skipsAudit("/admin/shipping-accounts/search")).toBe(true)
    expect(skipsAudit("/admin/shipping-accounts/orders/order_1")).toBe(false)
  })
})
