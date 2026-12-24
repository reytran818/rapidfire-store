import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { summarizeBody } from "../../../lib/staff/audit-summary"
import { matchRoute, requiredPermissions } from "../../../lib/staff/route-policy"
import { AGENT_ROLES, PERMISSION_KEYS, ROLE_PERMISSIONS, roleCan } from "../../../lib/staff/roles"
import { totalsFor } from "../../../lib/reporting-bridge/totals"

function sources(dir: string, exts = /\.(ts|tsx|js|mjs)$/): string[] {
  let entries: string[] = []
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  return entries.flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === "__tests__" || name === "node_modules" || name === ".next" ? [] : sources(path, exts)
    return exts.test(name) ? [path] : []
  })
}

const backend = join(__dirname, "..", "..", "..")

// Every identifier of the costing module and its tables. A file that shows or sends data to customers must not use any.
const COST = /lib\/costing|modules\/costing|COSTING_MODULE|\bcost_receipt\b|\bcost_average\b|\bcost_sale_snapshot\b|\bcost_size_profile\b|\bcost_material\b|\boperating_cost\b|\bdelivery_cost_rule\b|\border_delivery_cost\b|\bcost_production\b/

describe("cost, supplier and profit never leave the staff screens", () => {
  it("no store route, email builder, notification module, tracking code or the storefront touches cost data", () => {
    const places = [
      join(backend, "api", "store"),
      join(backend, "lib", "email"),
      join(backend, "modules", "email"),
      join(backend, "modules", "email-lifecycle"),
      join(backend, "lib", "visitor-tracking"),
      join(backend, "modules", "visitor-tracking"),
      join(backend, "lib", "reporting-bridge"),
      join(backend, "api", "admin", "reporting-bridge"),
      join(backend, "lib", "recommendations"),
      join(backend, "lib", "search"),
      join(backend, "..", "..", "storefront", "src"),
    ]
    const offenders = places.flatMap((dir) => sources(dir)).filter((file) => COST.test(readFileSync(file, "utf8")))
    expect(offenders).toEqual([])
  })

  it("the costing module has no module link, so no store query can join cost onto a product, order or customer", () => {
    const links = sources(join(backend, "links")).filter((file) => /costing|COSTING|cost_/.test(readFileSync(file, "utf8")))
    expect(links).toEqual([])
  })

  it("cost code never writes customer-readable metadata", () => {
    const files = [...sources(join(backend, "lib", "costing")), ...sources(join(backend, "api", "admin", "costs")), ...sources(join(backend, "modules", "costing"))]
    const writes = files.filter((file) => /updateOrders|updateCustomers|setMetadata|\bmetadata\s*:\s*\{/.test(readFileSync(file, "utf8").split("\n").filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*")).join("\n")))
    expect(writes).toEqual([])
  })

  it("the agent-engine totals route (/admin/reporting-bridge/totals) returns no cost, supplier or profit fields", () => {
    const body = JSON.stringify(totalsFor([], { start: "2026-01-01T00:00:00.000Z", end: "2026-02-01T00:00:00.000Z" }))
    expect(body).not.toMatch(/cost|supplier|profit|margin/i)
    const source = readFileSync(join(backend, "lib", "reporting-bridge", "totals.ts"), "utf8")
    expect(source).not.toMatch(/cost|supplier|profit|margin/i)
  })
})

describe("pay is not copied into the activity log", () => {
  it("keeps only the field names for running-cost writes", () => {
    const summary = summarizeBody({ kind: "va", name: "Sam", basis: "monthly", amount: "2500", hours_per_week: 20 }, "/admin/costs/operating")
    expect(summary.fields).toEqual(["kind", "name", "basis", "amount", "hours_per_week"])
    expect(summary.values).toEqual({})
    expect(summarizeBody({ amount: 2500 }, "/admin/costs/operating/opcost_123").values).toEqual({})
  })
})

describe("who may see and enter cost", () => {
  it("viewing cost and profit is owner, manager and accountant; no other role", () => {
    for (const role of ["owner", "manager", "accountant"] as const) expect(roleCan(role, "costs.view")).toBe(true)
    for (const role of ["fulfilment", "support", "integration"] as const) expect(roleCan(role, "costs.view")).toBe(false)
    expect(roleCan(null, "costs.view", "read_only")).toBe(false)
  })

  it("what each person is paid: owner and accountant; the manager sees only the total", () => {
    expect(roleCan("owner", "costs.pay_view")).toBe(true)
    expect(roleCan("accountant", "costs.pay_view")).toBe(true)
    expect(roleCan("manager", "costs.pay_view")).toBe(false)
    expect(roleCan("manager", "costs.view")).toBe(true)
  })

  it("editing cost settings is owner and manager; the accountant is read-only", () => {
    expect(roleCan("owner", "costs.edit")).toBe(true)
    expect(roleCan("manager", "costs.edit")).toBe(true)
    expect(roleCan("accountant", "costs.edit")).toBe(false)
  })

  it("catalog can read redacted restock history while all agent cost reads and actions stay denied", () => {
    for (const role of AGENT_ROLES) {
      const allowed = (method: string, path: string) => requiredPermissions(matchRoute(method, path), undefined).every((p) => roleCan(role, p))
      expect(allowed("GET", "/admin/inventory-ops/restock")).toBe(role === "catalog")
      expect(roleCan(role, "costs.view")).toBe(false)
      expect(allowed("GET", "/admin/costs/profit")).toBe(false)
      expect(allowed("POST", "/admin/costs/make-units")).toBe(false)
    }
  })

  it("non-agent roles that buy or edit stock retain cost access", () => {
    for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
      // Agent restock responses are redacted by the staff gate; cost actions remain denied.
      if (role === "integration" || (AGENT_ROLES as readonly string[]).includes(role)) continue
      if (permissions.includes("buying.view") || permissions.includes("inventory.edit")) expect(permissions).toContain("costs.view")
    }
  })

  it("new permissions exist exactly once", () => {
    for (const key of ["costs.view", "costs.edit", "costs.pay_view"]) expect(PERMISSION_KEYS.filter((k) => k === key)).toHaveLength(1)
  })

  it.each([
    ["GET", "/admin/costs/profit", "costs.view"],
    ["GET", "/admin/costs/products", "costs.view"],
    ["GET", "/admin/costs/products/prod_123", "costs.view"],
    ["GET", "/admin/costs/operating", "costs.view"],
    ["GET", "/admin/costs/orders/order_01ABCDEFGH", "costs.view"],
    ["GET", "/admin/costs/delivery-rules", "costs.view"],
    ["PUT", "/admin/costs/sizes/variant_123", "costs.edit"],
    ["POST", "/admin/costs/materials", "costs.edit"],
    ["PATCH", "/admin/costs/materials/costmat_123", "costs.edit"],
    ["POST", "/admin/costs/delivery-rules", "costs.edit"],
    ["PUT", "/admin/costs/orders/order_01ABCDEFGH/delivery", "costs.edit"],
    ["POST", "/admin/costs/operating", "costs.edit"],
    ["PUT", "/admin/costs/operating/opcost_123", "costs.edit"],
    ["DELETE", "/admin/costs/operating/opcost_123", "costs.edit"],
    ["POST", "/admin/costs/make-units", "inventory.edit"],
    ["POST", "/admin/costs/make-units/costpr_123/undo", "inventory.edit"],
    ["GET", "/admin/inventory-ops/restock/stkimp_123", "inventory.history"],
    ["GET", "/admin/inventory-ops/restock", "inventory.history"],
    ["GET", "/admin/inventory-ops/restock/stock.csv", "inventory.view"],
    ["POST", "/admin/inventory-ops/restock/apply", "inventory.edit"],
  ])("%s %s needs %s", (method, path, permission) => {
    expect(matchRoute(method, path).permission).toBe(permission)
  })

  it("an unlisted cost route is closed to everyone but owners and managers", () => {
    expect(matchRoute("POST", "/admin/costs/unknown-thing").permission).toBe("costs.edit")
  })
})
