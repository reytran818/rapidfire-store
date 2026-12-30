import { readFileSync } from "node:fs"
import { join } from "node:path"
import { AGENT_ROLES, NEVER_FOR_AGENT_ROLES, PERMISSION_KEYS, ROLES, ROLE_DESCRIPTIONS, ROLE_LABELS, ROLE_PERMISSIONS, isStaffRole, roleCan } from "../roles"
import { pagesFor } from "../../../admin/lib/nav-model"
import { matchRoute, requiredPermissions } from "../route-policy"
import { POST as assignKeyRole } from "../../../api/admin/staff/api-keys/[id]/role/route"
import { decide, requestKeys, type Actor } from "./role-matrix"

const ORDER = "order_01ABCDEFGHJKMNPQRSTVWXYZ12"
const actor = (role: string): Actor => ({ name: role, role, unassigned: "read_only" })
const can = (role: string, method: string, path: string, body: unknown = {}) => decide(actor(role), method, path, body)
const keys = requestKeys()
const split = (key: string) => {
  const [method, path, ...rest] = key.split(" ")
  return { method, path, body: JSON.parse(rest.join(" ")) as unknown }
}
const isRead = (method: string) => method === "GET" || method === "HEAD"
// A person's own saved screen layout is not store data (admin.read, by existing policy).
const ownScreen = (path: string) => /^\/admin\/(views|layouts)(\/|$)/.test(path)
const storeWrites = <T extends { method: string; path: string }>(rs: T[]) => rs.filter((r) => !isRead(r.method) && !ownScreen(r.path))

describe("agent roles are registered like the others", () => {
  it("are staff roles with a label and a plain description", () => {
    for (const r of AGENT_ROLES) {
      expect(isStaffRole(r)).toBe(true)
      expect(ROLES).toContain(r)
      expect(ROLE_DESCRIPTIONS[r].length).toBeGreaterThan(40)
    }
    expect(ROLE_LABELS.desk).toBe("Order desk (read-only)")
    expect(ROLE_LABELS.catalog).toBe("Catalog and stock")
    expect(ROLE_LABELS.marketing).toBe("Lifecycle and deals, proposals only")
  })

  it("can never hold staff.manage, settings.edit or any money permission", () => {
    for (const r of AGENT_ROLES) {
      for (const p of NEVER_FOR_AGENT_ROLES) expect(roleCan(r, p, "full")).toBe(false)
      for (const p of ROLE_PERMISSIONS[r]) expect(PERMISSION_KEYS).toContain(p)
    }
  })

  it("owner and manager hold every new view permission", () => {
    for (const p of ["payments.view", "customers.view", "marketing.view", "marketing.stats", "deliveries.view", "catalog.view", "inventory.view", "admin.ui", "lab.read", "listing.read", "uploads.read", "inventory.history"] as const) {
      expect(roleCan("owner", p, "full")).toBe(true)
      expect(roleCan("manager", p, "full")).toBe(true)
    }
  })

  it("shows each agent its existing admin screens", () => {
    const expected = {
      desk: ["deliveries", "emails", "lab", "low-stock", "order-tools", "shipping-accounts"],
      catalog: ["buying", "lab", "listing", "low-stock", "restock", "stock-history"],
      marketing: ["abandoned", "deals", "email-campaigns", "lab", "low-stock", "rewards"],
    }
    for (const role of AGENT_ROLES) {
      expect(pagesFor(ROLE_PERMISSIONS[role]).map((page) => page.id).sort()).toEqual(expected[role])
    }
  })

  it("API keys accept each new role through the owner route", async () => {
    for (const role of AGENT_ROLES) {
      const setApiKeyStaffRole = jest.fn(async () => ({ changed: true, before: null, entryId: "audit_test" }))
      const res = { locals: {} as Record<string, unknown>, json: jest.fn() }
      await assignKeyRole({ scope: { resolve: () => ({ setApiKeyStaffRole }) }, auth_context: { actor_type: "user", actor_id: "user_owner" }, params: { id: "apk_test" }, body: { role } } as never, res as never)
      expect(setApiKeyStaffRole).toHaveBeenCalledWith("apk_test", role, "user_owner")
    }
  })
})

describe("every discovered route, per new role", () => {
  const allowedFor = (role: string) => keys.map(split).filter((r) => can(role, r.method, r.path, r.body))

  it("covers the whole route surface", () => {
    expect(keys.length).toBeGreaterThan(1000)
  })

  it("no agent role is allowed anything that needs a permission it does not hold or must never hold", () => {
    for (const role of AGENT_ROLES) {
      for (const r of allowedFor(role)) {
        for (const p of requiredPermissions(matchRoute(r.method, r.path), r.body)) {
          expect(`${role} ${r.method} ${r.path} needs ${p}`).toBe(`${role} ${r.method} ${r.path} needs ${ROLE_PERMISSIONS[role].includes(p) ? p : "(held)"}`)
          expect(NEVER_FOR_AGENT_ROLES).not.toContain(p)
        }
      }
    }
  })

  it("no agent role holds admin.read: staff users, promotions, campaigns, price lists, tax, shipping and settings stay closed", () => {
    for (const role of AGENT_ROLES) {
      expect(ROLE_PERMISSIONS[role]).not.toContain("admin.read")
      for (const path of ["/admin/users", "/admin/users/user_01ABCDEFGHJKMNPQ", "/admin/promotions", "/admin/promotions/promo_01ABCDEFGHJKMNPQ", "/admin/campaigns", "/admin/campaigns/camp_01ABCDEFGHJKMNPQ", "/admin/price-lists", "/admin/tax-rates", "/admin/tax-regions", "/admin/shipping-options", "/admin/regions", "/admin/api-keys", "/admin/invites", "/admin/staff/roles", "/admin/staff/audit"]) {
        expect(`${role} ${path} ${can(role, "GET", path)}`).toBe(`${role} ${path} false`)
      }
    }
  })

  it("generation, import and certificate-reading logs are readable by the catalog role only", () => {
    const paths = ["/admin/listing-assistant/generations", "/admin/listing-assistant/generations/lgen_01ABCDEFGHJKMNPQ", "/admin/lab-data/import", "/admin/lab-data/import/imp_01ABCDEFGHJKMNPQ", "/admin/lab-data/coa/extractions", "/admin/lab-data/coa/extractions/coa_01ABCDEFGHJKMNPQ", "/admin/lab-data/coa/status"]
    for (const p of paths) {
      expect(`desk ${p} ${can("desk", "GET", p)}`).toBe(`desk ${p} false`)
      expect(`marketing ${p} ${can("marketing", "GET", p)}`).toBe(`marketing ${p} false`)
      expect(`catalog ${p} ${can("catalog", "GET", p)}`).toBe(`catalog ${p} true`)
    }
  })

  it("protects every lab, listing and upload log read, including HEAD and future routes", () => {
    const families = ["/admin/lab-data/import", "/admin/lab-data/coa", "/admin/listing-assistant", "/admin/uploads"]
    const paths = new Set([
      "/admin/lab-data/future-log", "/admin/lab-data/future-log/detail", "/admin/lab-data/products/prod_future/history",
      ...keys.map(split).filter((r) => isRead(r.method)).map((r) => r.path)
        .filter((path) => families.some((family) => path === family || path.startsWith(`${family}/`))),
      ...families.flatMap((family) => [family, `${family}/future-log`, `${family}/future-log/detail`]),
    ])
    for (const path of paths) {
      for (const method of ["GET", "HEAD"]) {
        for (const role of AGENT_ROLES) {
          expect(`${role} ${method} ${path} ${can(role, method, path)}`).toBe(`${role} ${method} ${path} ${role === "catalog"}`)
        }
      }
    }
  })

  it("protects the complete stock-history family, including future inventory operations", () => {
    for (const path of ["/admin/inventory-ops/movements", "/admin/inventory-ops/movements/export", "/admin/inventory-ops/future-history"]) {
      for (const method of ["GET", "HEAD"]) {
        for (const role of AGENT_ROLES) {
          expect(`${role} ${method} ${path} ${can(role, method, path)}`).toBe(`${role} ${method} ${path} ${role === "catalog"}`)
        }
      }
    }
  })

  it("allows every low-stock page read for every role offered that page", () => {
    for (const role of AGENT_ROLES) {
      expect(pagesFor(ROLE_PERMISSIONS[role]).some((page) => page.id === "low-stock")).toBe(true)
      for (const path of ["/admin/inventory-ops/low-stock", "/admin/inventory-ops/low-stock/digest", "/admin/stock-alerts?product_ids=prod_test"]) {
        for (const method of ["GET", "HEAD"]) expect(can(role, method, path)).toBe(true)
      }
    }
  })

  it("refuses every cost-bearing route, including stock actions that return calculated costs", () => {
    const requests = keys.map(split).filter((r) => r.path === "/admin/costs" || r.path.startsWith("/admin/costs/"))
    expect(requests).toEqual(expect.arrayContaining([
      expect.objectContaining({ method: "POST", path: "/admin/costs/make-units" }),
    ]))
    for (const role of AGENT_ROLES) {
      for (const { method, path, body } of requests) {
        expect(`${role} ${method} ${path} ${can(role, method, path, body)}`).toBe(`${role} ${method} ${path} false`)
      }
      for (const permission of ["costs.view", "costs.edit", "costs.pay_view"] as const) expect(roleCan(role, permission)).toBe(false)
    }
  })

  it("documents the customer-read gates for the email log, claim status and buy-again", () => {
    const memory = readFileSync(join(__dirname, "../../../../../../CLAUDE.md"), "utf8")
    for (const path of ["/admin/email/log", "/admin/staff/customers/:id/claim-status", "/admin/staff/customers/:id/email-status", "/admin/staff/customers/:id/buy-again"]) {
      const statement = memory.slice(memory.lastIndexOf(`\`GET ${path}`)).split("\n").slice(0, 2).join(" ")
      expect(statement).toContain("`customers.view`")
      expect(statement).not.toContain("`admin.read`")
    }
  })

  // The exact read surface of each agent role, by policy pattern. A new route, or a policy change that widens a role,
  // must be added here on purpose.
  const CATALOG_READS = [
    "/admin/staff/recommendations/also-bought",
    "/admin/collections", "/admin/collections/*", "/admin/product-categories", "/admin/product-categories/*", "/admin/product-options", "/admin/product-options/*",
    "/admin/product-tags", "/admin/product-tags/*", "/admin/product-types", "/admin/product-types/*", "/admin/product-variants", "/admin/product-variants/*",
    "/admin/products", "/admin/products/*", "/admin/sales-channels", "/admin/sales-channels/*", "/admin/shipping-profiles", "/admin/shipping-profiles/*",
    "/admin/lab-data/vocabulary", "/admin/lab-data/template.csv", "/admin/lab-data/products", "/admin/lab-data/products/:product_id", "/admin/inventory-ops/low-stock", "/admin/inventory-ops/low-stock/digest", "/admin/stock-alerts", "/admin/catalog-health", "/admin/catalog-health/history", "/admin/catalog-health/products/:id/image-alt",
  ]
  // Logs with staff attribution, costs and source files: the catalog role only.
  const LOG_READS = ["/admin/inventory-ops/*", "/admin/inventory-ops/restock", "/admin/inventory-ops/restock/:id", "/admin/lab-data/*", "/admin/listing-assistant", "/admin/uploads", "/admin/uploads/*", "/admin/lab-data/import", "/admin/lab-data/import/*", "/admin/lab-data/coa", "/admin/lab-data/coa/*", "/admin/listing-assistant/*"]
  const OWN_SCREEN = ["/admin/layouts", "/admin/layouts/*", "/admin/views", "/admin/views/*", "/admin/property-labels", "/admin/property-labels/*", "/admin/rbac/me/permissions", "/admin/staff/me", "/admin/users/me",
    // Owner question 75: every role reads the store record (name, currencies, default ids; no metadata).
    "/admin/stores", "/admin/stores/:id"]
  const STOCK_READS = ["/admin/inventory-items", "/admin/inventory-items/*", "/admin/inventory-ops/products/:product_id/stock", "/admin/inventory-ops/restock/stock.csv", "/admin/stock-locations", "/admin/stock-locations/*"]
  const readPatterns = (role: string) => [...new Set(allowedFor(role).filter((r) => isRead(r.method)).map((r) => matchRoute(r.method, r.path).policy?.pattern ?? `UNLISTED ${r.path}`))].sort()

  it("desk reads exactly its lane", () => {
    expect(readPatterns("desk")).toEqual([
      ...CATALOG_READS, ...OWN_SCREEN, ...STOCK_READS,
      "/admin/claims", "/admin/claims/*", "/admin/customer-groups", "/admin/customer-groups/*", "/admin/customers", "/admin/customers/*",
      "/admin/deliveries", "/admin/deliveries/*", "/admin/deliveries/orders/:id", "/admin/draft-orders", "/admin/draft-orders/*", "/admin/email/log", "/admin/exchanges", "/admin/exchanges/*",
      "/admin/loyalty/*", "/admin/notifications", "/admin/notifications/*", "/admin/order-changes", "/admin/order-changes/*", "/admin/order-edits", "/admin/order-edits/*",
      "/admin/orders", "/admin/orders/*", "/admin/returns", "/admin/returns/*", "/admin/rewards/*",
      // Shipping accounts: the desk reads which carrier account a customer ships on (never assigns or edits).
      "/admin/shipping-accounts", "/admin/shipping-accounts/*",
      "/admin/staff/customers/lookup", "/admin/staff/customers/:id/buy-again", "/admin/staff/customers/:id/claim-status", "/admin/staff/customers/:id/email-status", "/admin/staff/flags", "/admin/staff/notes", "/admin/staff/orders", "/admin/staff/orders/:id/tracking",
    ].sort())
  })

  it("catalog reads exactly its lane", () => {
    expect(readPatterns("catalog")).toEqual([...CATALOG_READS, ...LOG_READS, ...OWN_SCREEN, ...STOCK_READS, "/admin/reservations", "/admin/reservations/*", "/admin/forecasting/*"].sort())
  })

  it("marketing reads exactly its lane", () => {
    expect(readPatterns("marketing")).toEqual([
      ...CATALOG_READS, ...OWN_SCREEN,
      "/admin/abandoned-carts", "/admin/deals-fees/*", "/admin/deals-fees/cart-tip", "/admin/deals-fees/compare-sizes", "/admin/email/*", "/admin/email/campaigns", "/admin/loyalty/settings", "/admin/loyalty/summary", "/admin/rewards/settings", "/admin/rewards/settings/*",
    ].sort())
  })

  it("marketing has no writes at all", () => {
    expect(storeWrites(allowedFor("marketing"))).toEqual([])
  })

  it("desk writes only notes and flags (and bulk notes)", () => {
    const writes = storeWrites(allowedFor("desk")).map((r) => `${r.method} ${r.path} ${JSON.stringify(r.body)}`)
    // The shipping account customer search is a READ sent as POST (customers.view) so an email or phone stays out of URLs.
    expect(writes.sort()).toEqual(["DELETE /admin/staff/flags {}", "POST /admin/shipping-accounts/search {}", "POST /admin/staff/flags {}", "POST /admin/staff/notes {}", "POST /admin/staff/orders/bulk {}"])
  })

  it("catalog writes only catalogue, lab, listing and stock routes", () => {
    const perms = new Set<string>()
    for (const r of storeWrites(allowedFor("catalog"))) {
      for (const p of requiredPermissions(matchRoute(r.method, r.path), r.body)) perms.add(p)
    }
    expect([...perms].sort()).toEqual(["catalog.edit", "inventory.edit", "lab.edit", "listing.use"])
  })
})

describe("named routes from the brief", () => {
  const PAYMENT_READS = ["/admin/payments", "/admin/payments/pay_01ABCDEFGHJKMNPQRS", "/admin/cashapp/payments", "/admin/cashapp/orders/order_01ABCDEFGHJKMNPQ", "/admin/crypto/orders/order_01ABCDEFGHJKMNPQ", "/admin/crypto/staff-actions"]
  const CUSTOMER_READS = ["/admin/customers", "/admin/customers/cus_01ABCDEFGHJKMNPQ", "/admin/customer-groups", "/admin/orders", `/admin/orders/${ORDER}`, "/admin/draft-orders", "/admin/staff/orders", "/admin/staff/notes", "/admin/email/log"]

  it("desk reads orders, customers, stock, lab data, tracking, email log, delivery, buy-again and claim status", () => {
    for (const path of [...CUSTOMER_READS, "/admin/inventory-items", "/admin/lab-data/products", `/admin/staff/orders/${ORDER}/tracking`, "/admin/deliveries", "/admin/staff/customers/cus_01ABCDEFGHJKMNPQ/buy-again", "/admin/staff/customers/cus_01ABCDEFGHJKMNPQ/claim-status"]) {
      expect(`${path} ${can("desk", "GET", path)}`).toBe(`${path} true`)
    }
  })

  it("desk is refused the payment, Cash App and crypto routes but not the order page", () => {
    for (const path of PAYMENT_READS) expect(`${path} ${can("desk", "GET", path)}`).toBe(`${path} false`)
    expect(can("desk", "GET", `/admin/orders/${ORDER}`)).toBe(true)
  })

  it("desk edits no customers or groups, fulfils nothing, moves no money", () => {
    expect(can("desk", "POST", "/admin/customers/cus_01ABCDEFGHJKMNPQ")).toBe(false)
    expect(can("desk", "POST", "/admin/customer-groups/cusgroup_01ABCDEFGHJKMNPQ")).toBe(false)
    expect(can("desk", "POST", `/admin/orders/${ORDER}/fulfillments`)).toBe(false)
    expect(can("desk", "POST", "/admin/staff/orders/bulk", { action: "ship" })).toBe(false)
    expect(can("desk", "POST", "/admin/staff/orders/bulk", { action: "fulfil" })).toBe(false)
    expect(can("desk", "POST", "/admin/staff/orders/bulk", { action: "note" })).toBe(true)
    expect(can("desk", "POST", "/admin/payments/pay_01ABCDEFGHJKMNPQRS/refund")).toBe(false)
    expect(can("desk", "POST", "/admin/cashapp/payments/capay_01ABCDEFGHJKMNPQ/capture")).toBe(false)
  })

  it("catalog edits products, lab data and stock, reads buying and low stock; no prices, payments or customers", () => {
    expect(can("catalog", "POST", "/admin/products/prod_01ABCDEFGHJKMNPQRS", { title: "x" })).toBe(true)
    expect(can("catalog", "POST", "/admin/lab-data/products/prod_01ABCDEFGHJKMNPQRS")).toBe(true)
    expect(can("catalog", "POST", "/admin/listing-assistant/generations")).toBe(true)
    expect(can("catalog", "POST", "/admin/inventory-ops/restock/preview")).toBe(true)
    expect(can("catalog", "POST", "/admin/inventory-ops/restock/apply")).toBe(true)
    for (const method of ["GET", "HEAD"]) {
      expect(can("catalog", method, "/admin/inventory-ops/restock")).toBe(true)
      expect(can("catalog", method, "/admin/inventory-ops/restock/stimp_test")).toBe(true)
      expect(can("catalog", method, "/admin/inventory-ops/restock/stock.csv")).toBe(true)
      expect(can("desk", method, "/admin/inventory-ops/restock")).toBe(false)
      expect(can("marketing", method, "/admin/inventory-ops/restock")).toBe(false)
    }
    expect(can("catalog", "GET", "/admin/forecasting")).toBe(true)
    expect(can("catalog", "GET", "/admin/inventory-ops/low-stock")).toBe(true)
    for (const path of [...PAYMENT_READS, ...CUSTOMER_READS]) expect(`${path} ${can("catalog", "GET", path)}`).toBe(`${path} false`)
    for (const path of ["/admin/promotions", "/admin/price-lists/plist_01ABCDEFGHJKMNPQ"]) expect(can("catalog", "POST", path)).toBe(false)
    expect(can("catalog", "POST", "/admin/products/prod_01ABCDEFGHJKMNPQRS", { variants: [{ prices: [{ amount: 1 }] }] })).toBe(false)
    for (const path of ["import", "import/t1/confirm", "imports", "imports/t1/confirm"]) expect(can("catalog", "POST", `/admin/products/${path}`)).toBe(false)
    // A sale price in the metadata becomes a charged price.
    const variant = "/admin/products/prod_01ABCDEFGHJKMNPQRS/variants/variant_01ABCDEFGHJKMNPQRS"
    expect(can("catalog", "POST", variant, { metadata: { sale_price: 1 } })).toBe(false)
    expect(can("catalog", "POST", variant, { metadata: { sale_price: "" } })).toBe(false)
    // The metadata form of Medusa sends every key back.
    expect(can("catalog", "POST", variant, { metadata: { denomination: 1, sale_price: null, popular: true } })).toBe(true)
    expect(can("manager", "POST", variant, { metadata: { sale_price: 1 } })).toBe(true)
    for (const role of ["catalog", "manager"] as const) {
      expect(can(role, "DELETE", "/admin/stock-locations/sloc_01ABCDEFGHJKMNPQ")).toBe(false)
      expect(can(role, "POST", "/admin/stock-locations/sloc_01ABCDEFGHJKMNPQ/sales-channels")).toBe(false)
      expect(can(role, "POST", "/admin/inventory-items/iitem_01ABCDEFGHJKMNPQ/location-levels")).toBe(true)
    }
  })

  it("marketing reads email settings, abandoned-cart stats, deals and rewards settings; nothing is sent or changed", () => {
    for (const path of ["/admin/email/settings", "/admin/abandoned-carts", "/admin/deals-fees/settings", "/admin/deals-fees/deals", "/admin/loyalty/settings", "/admin/loyalty/summary", "/admin/products"]) {
      expect(`${path} ${can("marketing", "GET", path)}`).toBe(`${path} true`)
    }
    for (const path of [...PAYMENT_READS, ...CUSTOMER_READS, "/admin/exports/customers", "/admin/loyalty/accounts", "/admin/loyalty/customers/cus_01ABCDEFGHJKMNPQ"]) {
      expect(`${path} ${can("marketing", "GET", path)}`).toBe(`${path} false`)
    }
    for (const [method, path] of [["POST", "/admin/deals-fees/settings"], ["POST", "/admin/deals-fees/deals"], ["POST", "/admin/loyalty/settings"], ["POST", "/admin/email/settings"], ["POST", "/admin/email/log/x_1234567890/retry"]]) {
      expect(`${method} ${path} ${can("marketing", method, path)}`).toBe(`${method} ${path} false`)
    }
  })

  it("only owner, manager, marketing and growth read abandoned-cart stats and email settings", () => {
    for (const role of ROLES) {
      const expected = ["owner", "manager", "marketing", "growth"].includes(role)
      expect(`${role} ${can(role, "GET", "/admin/abandoned-carts")}`).toBe(`${role} ${expected}`)
      expect(`${role} ${can(role, "GET", "/admin/email/settings")}`).toBe(`${role} ${expected}`)
    }
  })
})
