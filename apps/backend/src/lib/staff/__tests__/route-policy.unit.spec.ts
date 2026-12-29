import { staffCreationAuthentication } from "../creation-auth"
import { readdirSync, statSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { ROLES, roleCan, PERMISSION_KEYS, ROLE_PERMISSIONS, UNASSIGNED_READS, permissionsFor } from "../roles"
import { bodyHasKey, bodyHasKeyValue, matchRoute, requiredPermissions, ROUTE_POLICIES, templateOf } from "../route-policy"

const ORDER = "order_01ABCDEFGHJKMNPQRSTVWXYZ12"
const PAYMENT = "capay_01ABCDEFGHJKMNPQRSTVWXYZ12"

function allowed(role: string | null, method: string, path: string, body?: unknown): boolean {
  const match = matchRoute(method, path)
  return requiredPermissions(match, body).every((p) => roleCan(role, p, "read_only"))
}

describe("route policy: a role is refused a route it lacks the permission for", () => {
  it("support cannot mark a Cash App payment paid; manager and owner can", () => {
    const path = `/admin/cashapp/payments/${PAYMENT}/capture`
    expect(allowed("support", "POST", path, { amount_received: "10.00" })).toBe(false)
    expect(allowed("fulfilment", "POST", path)).toBe(false)
    expect(allowed("accountant", "POST", path)).toBe(false)
    expect(allowed("manager", "POST", path)).toBe(true)
    expect(allowed("owner", "POST", path)).toBe(true)
    expect(matchRoute("POST", path).policy?.action).toBe("cashapp.mark_paid")
    expect(matchRoute("POST", path).policy?.money?.bodyKeys).toEqual(["amount_received"])
  })

  it("the payment-level reconciliation CSV is readable by the accountant and carries reports.view", () => {
    const path = "/admin/reports/payments.csv"
    expect(matchRoute("GET", path).policy?.pattern).toBe("/admin/reports/payments.csv")
    expect(requiredPermissions(matchRoute("GET", path), undefined)).toEqual(["reports.view"])
    expect(allowed("accountant", "GET", path)).toBe(true)
    expect(allowed("fulfilment", "GET", path)).toBe(false)
  })

  it("only owner and manager cancel unpaid Cash App orders or run auto-cancel", () => {
    expect(allowed("fulfilment", "POST", `/admin/cashapp/payments/${PAYMENT}/cancel`)).toBe(false)
    expect(allowed("manager", "POST", "/admin/cashapp/auto-cancel")).toBe(true)
    expect(allowed("support", "POST", "/admin/cashapp/auto-cancel")).toBe(false)
  })

  it("fulfilment staff can fulfil and ship but not cancel or refund", () => {
    expect(allowed("fulfilment", "POST", `/admin/orders/${ORDER}/fulfillments`)).toBe(true)
    expect(allowed("fulfilment", "POST", `/admin/orders/${ORDER}/fulfillments/ful_01ABCDEFGHJKMNPQ/shipments`)).toBe(true)
    expect(allowed("fulfilment", "POST", `/admin/orders/${ORDER}/cancel`)).toBe(false)
    expect(allowed("fulfilment", "POST", `/admin/payments/pay_01ABCDEFGHJKMNPQRS/refund`)).toBe(false)
    expect(allowed("fulfilment", "POST", `/admin/payments/pay_01ABCDEFGHJKMNPQRS/capture`)).toBe(false)
    expect(allowed("manager", "POST", `/admin/payments/pay_01ABCDEFGHJKMNPQRS/refund`)).toBe(true)
  })

  it("prices and promotions need prices.edit, also when a product edit carries prices", () => {
    expect(allowed("support", "POST", "/admin/promotions")).toBe(false)
    expect(allowed("manager", "POST", "/admin/promotions")).toBe(true)
    expect(allowed("manager", "POST", `/admin/price-lists/plist_01ABCDEFGHJKMNPQ`)).toBe(true)
    expect(allowed("fulfilment", "POST", `/admin/price-lists/plist_01ABCDEFGHJKMNPQ`)).toBe(false)
    const productPath = "/admin/products/prod_01ABCDEFGHJKMNPQRS"
    const withPrices = { variants: [{ id: "v1", prices: [{ amount: 5, currency_code: "usd" }] }] }
    // no catalog.edit-only role exists today, so check the requirement itself
    expect(requiredPermissions(matchRoute("POST", productPath), { title: "x" })).toEqual(["catalog.edit"])
    expect(requiredPermissions(matchRoute("POST", productPath), withPrices).sort()).toEqual(["catalog.edit", "prices.edit"])
  })

  it("rewards, deals, payouts and settings are closed to the lower roles", () => {
    expect(allowed("support", "POST", "/admin/loyalty/customers/cus_01ABCDEFGHJKMNPQ/adjust", { amount: 5 })).toBe(false)
    expect(allowed("manager", "POST", "/admin/loyalty/customers/cus_01ABCDEFGHJKMNPQ/adjust", { amount: 5 })).toBe(true)
    expect(matchRoute("POST", "/admin/loyalty/settings").permission).toBe("rewards.settings")
    expect(matchRoute("POST", "/admin/deals-fees/rules").permission).toBe("deals.edit")
    expect(allowed("manager", "POST", "/admin/affiliates/aff_01ABCDEFGHJKMNPQ/payouts")).toBe(true)
    expect(allowed("support", "POST", "/admin/affiliates/aff_01ABCDEFGHJKMNPQ/payouts")).toBe(false)
    expect(allowed("manager", "POST", "/admin/stores/store_01ABCDEFGHJKMNPQ")).toBe(false)
    expect(allowed("owner", "POST", "/admin/stores/store_01ABCDEFGHJKMNPQ")).toBe(true)
  })

  it("the catalog health report uses catalog.view and preserves existing read access", () => {
    expect(matchRoute("GET", "/admin/catalog-health").permission).toBe("catalog.view")
    for (const role of ["owner", "manager", "fulfilment", "support", "accountant"]) {
      expect(allowed(role, "GET", "/admin/catalog-health")).toBe(true)
    }
    expect(allowed("integration", "GET", "/admin/catalog-health")).toBe(false)
    expect(allowed("support", "POST", "/admin/catalog-health")).toBe(false)
  })

  it("reads of sensitive screens are gated; ordinary reads are open to every role", () => {
    expect(allowed("support", "GET", "/admin/affiliates")).toBe(false)
    expect(allowed("accountant", "GET", "/admin/affiliates")).toBe(true)
    expect(allowed("support", "GET", "/admin/visitors/stats")).toBe(false)
    expect(allowed("fulfilment", "GET", "/admin/forecasting")).toBe(false)
    expect(allowed("support", "GET", "/admin/orders")).toBe(true)
    expect(allowed("fulfilment", "GET", "/admin/customers")).toBe(true)
    expect(allowed("support", "GET", "/admin/staff/audit")).toBe(false)
    expect(allowed("accountant", "GET", "/admin/staff/audit")).toBe(true)
    // Owner decision 2026-12-04: managers open the Staff page (staff.invite); which roles they give is checked in the service.
    expect(allowed("manager", "GET", "/admin/staff/roles")).toBe(true)
    expect(allowed("support", "GET", "/admin/staff/roles")).toBe(false)
    expect(allowed("support", "GET", "/admin/staff/me")).toBe(true)
  })

  it("a write on a route nobody listed needs admin.write; an unlisted READ needs settings.edit (owner only)", () => {
    const match = matchRoute("POST", "/admin/some-new-lane/things")
    expect(match.policy).toBeNull()
    expect(match.permission).toBe("admin.write")
    expect(allowed("support", "POST", "/admin/some-new-lane/things")).toBe(false)
    expect(allowed("manager", "POST", "/admin/some-new-lane/things")).toBe(true)
    expect(matchRoute("GET", "/admin/some-new-lane/things").permission).toBe("settings.edit")
    expect(allowed("manager", "GET", "/admin/some-new-lane/things")).toBe(false)
    expect(allowed("owner", "GET", "/admin/some-new-lane/things")).toBe(true)
  })

  it("a user may edit their own profile without settings.edit", () => {
    const match = matchRoute("POST", "/admin/users/user_01ABCDEFGHJKMNPQ")
    expect(match.policy?.selfParam).toBe("id")
    expect(match.params.id).toBe("user_01ABCDEFGHJKMNPQ")
    expect(match.permission).toBe("settings.edit")
  })

  it("every policy names a real permission and a method", () => {
    for (const policy of ROUTE_POLICIES) {
      expect(policy.methods.length).toBeGreaterThan(0)
      if (policy.permission) {
        expect(PERMISSION_KEYS).toContain(policy.permission)
      }
      for (const p of Object.values(policy.bodyKeyRequires ?? {})) {
        expect(PERMISSION_KEYS).toContain(p)
      }
    }
  })

  it("setting a product to published needs catalog.publish (owner and manager); a draft edit does not", () => {
    const path = "/admin/products/prod_01ABCDEFGHJKMNPQRS"
    expect(requiredPermissions(matchRoute("POST", path), { status: "published" })).toContain("catalog.publish")
    expect(requiredPermissions(matchRoute("POST", path), { status: "Published " })).toContain("catalog.publish")
    expect(requiredPermissions(matchRoute("POST", "/admin/products"), { title: "x", status: "published" })).toContain("catalog.publish")
    expect(requiredPermissions(matchRoute("POST", "/admin/products/batch"), { update: [{ id: "prod_1", status: "published" }] })).toContain("catalog.publish")
    expect(requiredPermissions(matchRoute("POST", path), { status: "draft" })).not.toContain("catalog.publish")
    expect(requiredPermissions(matchRoute("POST", path), { title: "published" })).not.toContain("catalog.publish")
    expect(allowed("catalog", "POST", path, { status: "published" })).toBe(false)
    expect(allowed("catalog", "POST", path, { status: "draft" })).toBe(true)
    expect(allowed("manager", "POST", path, { status: "published" })).toBe(true)
    expect(allowed("owner", "POST", path, { status: "published" })).toBe(true)
    for (const role of ["fulfilment", "support", "accountant", "desk", "marketing"]) expect(allowed(role, "POST", path, { status: "published" })).toBe(false)
  })

  it("bodyHasKeyValue matches a key holding the value at any depth only", () => {
    expect(bodyHasKeyValue({ a: [{ status: "published" }] }, "status", "published")).toBe(true)
    expect(bodyHasKeyValue({ status: ["published"] }, "status", "published")).toBe(false)
    expect(bodyHasKeyValue({ status: "draft" }, "status", "published")).toBe(false)
  })

  it("a user with no role can look at ordinary screens and change nothing", () => {
    expect(requiredPermissions(matchRoute("GET", "/admin/products"), {}).every((p) => roleCan(null, p, "read_only"))).toBe(true)
    // Orders and customers carry personal data: closed until a role is assigned.
    expect(requiredPermissions(matchRoute("GET", "/admin/orders"), {}).every((p) => roleCan(null, p, "read_only"))).toBe(false)
    for (const [m, p] of [["POST", `/admin/cashapp/payments/${PAYMENT}/capture`], ["GET", "/admin/invites"], ["GET", "/admin/affiliates"], ["POST", "/admin/staff/roles/user_01ABCDEFGHJKMNPQ"]]) {
      expect(requiredPermissions(matchRoute(m, p), {}).every((x) => roleCan(null, x, "read_only"))).toBe(false)
    }
  })
})

describe("helpers", () => {
  it("templateOf replaces ids and drops nothing else", () => {
    expect(templateOf(`/admin/orders/${ORDER}/fulfillments?x=1`)).toBe("/admin/orders/:id/fulfillments")
    expect(templateOf("/admin/staff/audit/export.csv")).toBe("/admin/staff/audit/export.csv")
  })

  it("bodyHasKey finds nested keys and stops at a depth", () => {
    expect(bodyHasKey({ a: [{ b: { prices: [] } }] }, ["prices"])).toBe(true)
    expect(bodyHasKey({ a: 1 }, ["prices"])).toBe(false)
    expect(bodyHasKey(null, ["prices"])).toBe(false)
  })
})

// The custom admin routes that exist today must each have an explicit policy, so a new route cannot be silently
// left to the admin.write fallback by accident. Routes added later by other lanes fall back to admin.write (safe,
// closed to the lower roles) until someone lists them; this test only pins the ones we know.
function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? routeFiles(path) : name === "route.ts" ? [path] : []
  })
}

describe("reviews and testimonials", () => {
  it("owner, manager and support moderate; fulfilment and the accountant neither read nor change", () => {
    for (const [method, path] of [["GET", "/admin/reviews"], ["POST", "/admin/reviews/rev_01ABCDEFGHJKMNPQ"], ["GET", "/admin/testimonials"], ["POST", "/admin/testimonials"], ["DELETE", "/admin/testimonials/testi_01ABCDEFGHJKMNPQ"], ["POST", "/admin/testimonials/screen"]] as const) {
      expect(allowed("owner", method, path)).toBe(true)
      expect(allowed("manager", method, path)).toBe(true)
      expect(allowed("support", method, path)).toBe(true)
      expect(allowed("fulfilment", method, path)).toBe(false)
      expect(allowed("accountant", method, path)).toBe(false)
    }
  })
})

describe("existing custom admin routes are all covered by a policy", () => {
  const root = join(__dirname, "..", "..", "..", "api", "admin")
  const COVERED = ["affiliates", "cashapp", "crypto", "forecasting", "lab-data", "listing-assistant", "visitors", "staff", "reviews", "testimonials"]
  for (const file of routeFiles(root)) {
    const rel = relative(root, file).split(sep)
    if (!COVERED.includes(rel[0])) continue
    const methods = [...readFileSync(file, "utf8").matchAll(/export (?:async )?function (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1])
    const path = "/admin/" + rel.slice(0, -1).map((s) => (s.startsWith("[") ? `x_${"0".repeat(10)}` : s)).join("/")
    for (const method of methods) {
      it(`${method} ${path.replace(/x_0+/g, ":id")}`, () => {
        const match = matchRoute(method, path)
        if (method === "GET" && rel[0] !== "staff") {
          // reads of the screens we gate must be gated; plain reads (cashapp, lab-data, ...) stay open
          if (["affiliates", "forecasting", "visitors", "reviews", "testimonials"].includes(rel[0])) expect(match.permission).not.toBeNull()
          return
        }
        if (method === "GET") return
        expect(match.policy).not.toBeNull()
        expect(match.permission).not.toBe("admin.write")
      })
    }
  }

  it("every role is refused at least one thing the owner can do", () => {
    for (const role of ROLES) {
      if (role === "owner") continue
      expect(PERMISSION_KEYS.some((p) => roleCan("owner", p, "full") && !roleCan(role, p, "full"))).toBe(true)
    }
  })
})

describe("the router's view of a path cannot be used to dodge a policy", () => {
  it("case, percent-escapes and trailing slashes reach the same policy", () => {
    for (const path of ["/admin/AFFILIATES", "/admin/%61ffiliates", "/admin/affiliates/", "//admin//affiliates", "/admin/Affiliates?x=1"]) {
      expect(matchRoute("GET", path).permission).toBe("affiliates.view")
      expect(allowed("support", "GET", path)).toBe(false)
    }
    const capture = `/admin/CashApp/payments/${PAYMENT}/Capture`
    expect(matchRoute("POST", capture).policy?.action).toBe("cashapp.mark_paid")
    expect(allowed("support", "POST", `/admin/%63ashapp/payments/${PAYMENT}/capture`)).toBe(false)
  })

  it("a malformed escape matches nothing, so a write falls to the closed default", () => {
    const m = matchRoute("POST", "/admin/%E0%A4%A/things")
    expect(m.policy).toBeNull()
    expect(m.permission).toBe("admin.write")
  })
})

describe("money routes outside the payment routes", () => {
  it("mark-as-paid, credit lines and OctoCart captures and refunds are money permissions with audit tagging", () => {
    const mark = matchRoute("POST", "/admin/payment-collections/paycol_01ABCDEFGHJKMNPQ/mark-as-paid")
    expect(mark.permission).toBe("payments.capture")
    expect(mark.policy?.money).toBeDefined()
    expect(allowed("support", "POST", "/admin/payment-collections/paycol_01ABCDEFGHJKMNPQ/mark-as-paid")).toBe(false)
    const credit = matchRoute("POST", `/admin/orders/${ORDER}/credit-lines`)
    expect(credit.permission).toBe("payments.refund")
    expect(credit.policy?.money?.bodyKeys).toEqual(["amount"])
    expect(matchRoute("POST", "/admin/octocart/payments/pay_01ABCDEFGHJKMNPQ/capture").permission).toBe("payments.capture")
    expect(matchRoute("POST", "/admin/octocart/refund-intents").policy?.money?.bodyKeys).toEqual(["amount_minor"])
    expect(matchRoute("POST", "/admin/octocart/source-orders/order_01ABCDEFGHJKMNPQ/shipments").permission).toBe("orders.fulfil")
    expect(allowed("fulfilment", "POST", "/admin/octocart/source-orders/order_01ABCDEFGHJKMNPQ/fulfillments")).toBe(true)
    for (const p of ["/admin/octocart/setup", "/admin/octocart/onboarding/terms", "/admin/octocart/connections/c1/shipping-option"]) {
      expect(matchRoute("POST", p).permission).toBe("settings.edit")
    }
  })

  it("a product import needs prices.edit, and a long body array cannot hide a price", () => {
    expect(matchRoute("POST", "/admin/products/import").permission).toBe("prices.edit")
    expect(matchRoute("POST", "/admin/products/import/confirm").permission).toBe("prices.edit")
    // Medusa's second import address, and the statuses in the file.
    for (const path of ["import", "import/t1/confirm", "imports", "imports/t1/confirm"]) {
      expect(requiredPermissions(matchRoute("POST", `/admin/products/${path}`), {}).sort()).toEqual(["catalog.publish", "prices.edit"])
    }
    const many = Array.from({ length: 300 }, () => ({ title: "x" }))
    many.push({ prices: [{ amount: 1 }] } as never)
    expect(bodyHasKey(many, ["prices"])).toBe(true)
    expect(bodyHasKey({ variants: many }, ["prices"])).toBe(true)
  })

  it("GET-only staff routes also cover HEAD", () => {
    for (const p of ["/admin/staff/roles", "/admin/staff/audit", "/admin/staff/audit/export.csv"]) {
      expect(matchRoute("HEAD", p).policy).not.toBeNull()
    }
  })
})

// Every admin route that Medusa, the OctoCart plugin and this repo actually register must match a policy: a new or
// plugin route can never fall through to the default (which is owner-only for reads and owner/manager for writes, but
// a silent fall-through is how the invite-token read and the workflow runner escaped the gate).
function adminRoutes(): string[] {
  const repo = join(__dirname, "..", "..", "..", "..", "..", "..")
  const roots: Array<{ dir: string; kind: "dist" | "src" }> = [
    { dir: join(repo, "node_modules", "@medusajs", "medusa", "dist", "api", "admin"), kind: "dist" },
    { dir: join(repo, "node_modules", "@octopay", "medusa", ".medusa", "server", "src", "api", "admin"), kind: "dist" },
    { dir: join(__dirname, "..", "..", "..", "api", "admin"), kind: "src" },
  ]
  // The staff entrypoints outside /admin must be inventoried from both core and our overrides.
  for (const root of [...roots].filter((root) => !root.dir.includes("@octopay"))) {
    roots.push({ ...root, dir: join(root.dir, "..", "auth") })
    roots.push({ ...root, dir: join(root.dir, "..", "cloud") })
  }
  const out: string[] = []
  for (const { dir, kind } of roots) {
    let files: string[] = []
    try {
      files = routeFilesAny(dir, kind === "dist" ? "route.js" : "route.ts")
    } catch {
      continue // an optional plugin that is not installed
    }
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      const methods = [
        ...text.matchAll(kind === "dist" ? /exports\.(GET|POST|PUT|PATCH|DELETE)\s*=/g : /export (?:async )?function (GET|POST|PUT|PATCH|DELETE)\b/g),
      ].map((m) => m[1])
      const path =
        `/${dir.split(sep).at(-1)}/` +
        relative(dir, file)
          .split(sep)
          .slice(0, -1)
          .map((seg) => (/^\[.*\]$/.test(seg) ? `x_${"0".repeat(12)}` : seg))
          .join("/")
      if (!path.startsWith("/admin/") && !/^\/(?:auth\/[^/]+\/user|cloud\/auth\/users)$/.test(path)) continue
      for (const m of new Set(methods)) out.push(`${m} ${path.replace(/\/$/, "")}`)
    }
  }
  return out
}

function routeFilesAny(dir: string, name: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? routeFilesAny(p, name) : n === name ? [p] : []
  })
}

describe("route coverage: every registered admin route matches an explicit policy", () => {
  const routes = adminRoutes()

  it("found Medusa's, the plugin's and our own routes", () => {
    expect(routes.length).toBeGreaterThan(300)
    expect(routes.some((r) => r.startsWith("GET /admin/invites"))).toBe(true)
    expect(routes.some((r) => r.includes("/admin/octocart/setup"))).toBe(true)
    expect(routes.some((r) => r.includes("/admin/staff/roles"))).toBe(true)
    expect(routes.filter((r) => r.startsWith("POST /auth/")).length).toBe(2)
    expect(routes.filter((r) => r === "POST /cloud/auth/users").length).toBe(2)
  })

  it("none falls through to the default", () => {
    const unmatched = routes.filter((r) => {
      const [method, path] = r.split(" ")
      return path.startsWith("/admin") ? matchRoute(method, path).policy === null : !staffCreationAuthentication(path)
    })
    expect(unmatched).toEqual([])
  })

  it("every write that moves money or changes access is not open to the lower roles", () => {
    const sensitive = routes.filter((r) => /\/(invites|api-keys|workflows-executions|octocart|rbac)(\/|$)/.test(r.split(" ")[1]) || /credit-lines|mark-as-paid/.test(r))
    expect(sensitive.length).toBeGreaterThan(10)
    for (const r of sensitive) {
      const [method, path] = r.split(" ")
      if (path.startsWith("/admin/invites/accept") || path === "/admin/rbac/me/permissions" || path.includes("/source-orders/")) continue // accept has no user yet; fulfilment ships
      for (const role of ["fulfilment", "support", "accountant", null]) {
        expect(`${r} role=${role} allowed=${allowed(role, method, path, {})}`).toBe(`${r} role=${role} allowed=false`)
      }
    }
  })

  it("every plain read is explicit and held by the roles that need it (unknown roles get nothing)", () => {
    for (const p of ["/admin/orders", "/admin/products", "/admin/customers"]) {
      expect(allowed("accountant", "GET", p)).toBe(true)
      expect(allowed("support", "GET", p)).toBe(true)
      expect(allowed("superuser", "GET", p)).toBe(false)
    }
  })
})


it.each(["/auth/emailpass/user", "/cloud/auth/users"])("requires explicit staff-creation authentication for %s", (path) => {
  expect(staffCreationAuthentication(path)).toEqual({ actor: "user", methods: path.startsWith("/auth/") ? ["bearer"] : ["session", "bearer"], allowUnregistered: true, provider: path.startsWith("/auth/") ? "emailpass" : "cloud" })
})

it("gates historical refund allocation with the same permission as cash refunds", () => {
  const path = "/admin/payments/pay_1/refunds/refund_1/allocation"
  expect(matchRoute("POST", path).permission).toBe("payments.refund")
  expect(matchRoute("POST", path).policy?.action).toBe("payments.refund_allocation_recorded")
  for (const role of ["support", "fulfilment", "accountant"]) expect(allowed(role, "POST", path)).toBe(false)
  for (const role of ["manager", "owner"]) expect(allowed(role, "POST", path)).toBe(true)
})

it("gates clearing an unconfirmed refund with the refund permission and an audit action", () => {
  const path = "/admin/payments/pay_1/refund/clear-unconfirmed"
  expect(matchRoute("POST", path).permission).toBe("payments.refund")
  expect(matchRoute("POST", path).policy?.action).toBe("payments.refund_unconfirmed_cleared")
  for (const role of ["support", "fulfilment", "accountant", "desk"]) expect(allowed(role, "POST", path)).toBe(false)
  for (const role of ["manager", "owner"]) expect(allowed(role, "POST", path)).toBe(true)
})

it.each(["fulfil", "ship"])("carries the dynamic bulk %s permission through transaction authorization", (action) => {
  expect(requiredPermissions(matchRoute("POST", "/admin/staff/orders/bulk"), { action })).toEqual(["orders.notes", "orders.fulfil"])
})

describe("order stage report access", () => {
  it("is an admin.read + customers.view GET: fulfilment and support read it, an agent role without admin.read cannot", () => {
    for (const path of ["/admin/staff/orders/stages", "/admin/staff/order-stages"]) {
      expect(requiredPermissions(matchRoute("GET", path), undefined)).toEqual(["admin.read", "customers.view"])
      expect(allowed("fulfilment", "GET", path)).toBe(true)
      expect(allowed("support", "GET", path)).toBe(true)
      expect(allowed("desk", "GET", path)).toBe(false)
    }
  })
})

describe("route policy: the tester flag changes reports, so it is owner/manager only", () => {
  const flags = (flag: string, action = "set") => ({ action, target_type: "customer", target_id: "cus_example", flag })
  it("fulfilment, support and desk can set other flags but not tester; owner and manager can", () => {
    for (const role of ["fulfilment", "support", "desk"]) {
      expect(allowed(role, "POST", "/admin/staff/flags", flags("rep_follow_up"))).toBe(true)
      expect(allowed(role, "POST", "/admin/staff/flags", flags("tester"))).toBe(false)
      expect(allowed(role, "POST", "/admin/staff/flags", flags("tester", "clear"))).toBe(false)
    }
    for (const role of ["owner", "manager"]) expect(allowed(role, "POST", "/admin/staff/flags", flags("tester"))).toBe(true)
  })
})

describe("route policy: plugin status and versions reads are owner and manager (owner decision 2026-12-07)", () => {
  const READS: Array<[string, string]> = [
    ["GET", "/admin/octopay/status"],
    ["GET", "/admin/octopay/versions"],
    ["GET", "/admin/octopay/status/"],
    ["GET", "/ADMIN/OCTOPAY/VERSIONS"],
  ]

  it.each(READS)("%s %s needs payments.plugin_status_view: owner and manager only", (method, path) => {
    expect(requiredPermissions(matchRoute(method, path), {})).toEqual(["payments.plugin_status_view"])
    expect(allowed("owner", method, path, {})).toBe(true)
    expect(allowed("manager", method, path, {})).toBe(true)
    for (const role of ROLES.filter((r) => r !== "owner" && r !== "manager")) expect(allowed(role, method, path, {})).toBe(false)
    expect(allowed(null, method, path, {})).toBe(false)
  })

  it("the permission is held by owner and manager and by no role below manager, agent or unassigned account", () => {
    expect(ROLE_PERMISSIONS.owner).toContain("payments.plugin_status_view")
    expect(ROLE_PERMISSIONS.manager).toContain("payments.plugin_status_view")
    for (const role of ROLES.filter((r) => r !== "owner" && r !== "manager")) {
      expect({ role, held: ROLE_PERMISSIONS[role].includes("payments.plugin_status_view") }).toEqual({ role, held: false })
    }
    expect(UNASSIGNED_READS).not.toContain("payments.plugin_status_view")
  })

  it("legacy full access and unassigned accounts are refused in every unassigned mode (review fix 2026-12-07)", () => {
    for (const [method, path] of READS) {
      const needed = requiredPermissions(matchRoute(method, path), {})
      for (const mode of ["full", "read_only"] as const) {
        expect({ mode, legacy: needed.every((p) => roleCan("legacy_full", p, mode)) }).toEqual({ mode, legacy: false })
        expect({ mode, unassigned: needed.every((p) => roleCan(null, p, mode)) }).toEqual({ mode, unassigned: false })
        expect({ mode, unknown: needed.every((p) => roleCan("not_a_role", p, mode)) }).toEqual({ mode, unknown: false })
        expect(needed.every((p) => roleCan("owner", p, mode))).toBe(true)
        expect(needed.every((p) => roleCan("manager", p, mode))).toBe(true)
        for (const role of ROLES.filter((r) => r !== "owner" && r !== "manager")) {
          expect({ mode, role, ok: needed.every((p) => roleCan(role, p, mode)) }).toEqual({ mode, role, ok: false })
        }
      }
    }
    expect(permissionsFor("legacy_full", "full")).not.toContain("payments.plugin_status_view")
    expect(permissionsFor(null, "full")).not.toContain("payments.plugin_status_view")
  })

  it("the guard changes no other permission for legacy full access or unassigned full access", () => {
    for (const p of PERMISSION_KEYS.filter((k) => k !== "payments.plugin_status_view")) {
      expect({ p, legacy: roleCan("legacy_full", p, "read_only") }).toEqual({ p, legacy: true })
      expect({ p, unassigned: roleCan(null, p, "full") }).toEqual({ p, unassigned: true })
    }
    // The rest of /admin/octopay keeps its existing settings.edit rule, which legacy full access still holds.
    expect(requiredPermissions(matchRoute("GET", "/admin/octopay/tracking-health"), {})).toEqual(["settings.edit"])
    expect(roleCan("legacy_full", "settings.edit", "read_only")).toBe(true)
  })

  it("every other method on status and versions stays owner-only", () => {
    for (const path of ["/admin/octopay/status", "/admin/octopay/versions"]) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        expect(requiredPermissions(matchRoute(method, path), {})).toEqual(["settings.edit"])
        expect(allowed("manager", method, path, {})).toBe(false)
      }
    }
  })

  it("deeper paths under status and versions are not opened", () => {
    for (const path of ["/admin/octopay/status/x", "/admin/octopay/versions/x", "/admin/octopay/statuses", "/admin/octopay/tracking-health"]) {
      expect(requiredPermissions(matchRoute("GET", path), {})).toEqual(["settings.edit"])
      expect(allowed("manager", "GET", path, {})).toBe(false)
    }
  })

  it("the manager is refused every other installed /admin/octopay route and method", () => {
    const pluginRoot = join(require.resolve("@octopay/medusa/package.json"), "..")
    const base = join(pluginRoot, ".medusa/server/src/api/admin/octopay")
    const routes: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (name === "route.js") routes.push("/" + relative(base, dir).split(sep).join("/"))
      }
    }
    walk(base)
    for (const route of routes) {
      const path = `/admin/octopay${route.replace(/\[[^\]]+\]/g, "x1")}`
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        if (method === "GET" && (route === "/status" || route === "/versions")) continue
        expect({ method, path, allowed: allowed("manager", method, path, {}) }).toEqual({ method, path, allowed: false })
        expect(allowed("owner", method, path, {})).toBe(true)
      }
    }
  })
})

describe("route policy: OctoSwitch plugin 0.9.2 to 0.9.7 /admin/octopay routes are owner-only", () => {
  const COPY = "copy_01ABCDEFGHJKMNPQRSTVWXYZ12"
  const NEW_ROUTES: Array<[string, string]> = [
    ["GET", "/admin/octopay/tracking-health"],
    ["GET", `/admin/octopay/main-store/copies/${COPY}/refund`],
    ["POST", `/admin/octopay/main-store/copies/${COPY}/refund`],
    // Plugin 0.9.4: sub-store returns, held order copies for adoption, and the stock key. Owner-only through the catch-all.
    ["POST", `/admin/octopay/main-store/copies/${COPY}/return`],
    ["GET", `/admin/octopay/main-store/copies/${COPY}/return`],
    ["POST", "/admin/octopay/main-store/order-mirror/holds"],
    ["GET", "/admin/octopay/stock-key"],
    ["POST", "/admin/octopay/stock-key"],
    // Plugin 0.9.4 on the /admin/octocart side: the main store's stock key and marking a sub-store return paid.
    ["GET", "/admin/octocart/forwarding/ref_1/stock-key"],
    ["POST", "/admin/octocart/forwarding/ref_1/stock-key"],
    ["POST", "/admin/octocart/forwarding/ref_1/returns/ret_1/mark-paid"],
    // Plugin 0.9.6: the Stores page, module switches, system check, updates and page pieces (all reads plus owner presses).
    ["GET", "/admin/octopay/system-check"],
    ["GET", "/admin/octopay/modules"],
    ["POST", "/admin/octopay/modules"],
    ["GET", "/admin/octopay/plugin-quote"],
    ["POST", "/admin/octopay/plugin-quote"],
    ["GET", "/admin/octopay/served-pieces"],
    ["POST", "/admin/octopay/served-pieces"],
    ["GET", "/admin/octopay/updates"],
    ["POST", "/admin/octopay/updates"],
    ["GET", "/admin/octopay/stores"],
    ["GET", "/admin/octopay/stores/ref_1/products"],
    ["GET", "/admin/octopay/main-store/products"],
    ["GET", `/admin/octopay/main-store/copies/${COPY}`],
    ["GET", `/admin/octopay/main-store/copies/${COPY}/prices`],
    ["GET", "/admin/octocart/forwarding/ref_1/catalog/limits"],
    ["POST", "/admin/octocart/forwarding/ref_1/catalog/limits"],
    ["GET", "/admin/octocart/forwarding/ref_1/feed-source"],
    ["POST", "/admin/octocart/forwarding/ref_1/feed-source"],
    // Plugin 0.9.6, money: refunds at the card company a payment it took after the order was cancelled here.
    ["POST", "/admin/octocart/recovery-records/rec_1/refund-captured"],
  ]

  it.each(NEW_ROUTES)("%s %s needs settings.edit: owner only", (method, path) => {
    expect(requiredPermissions(matchRoute(method, path), {})).toEqual(["settings.edit"])
    expect(allowed("owner", method, path, {})).toBe(true)
    for (const role of ROLES.filter((r) => r !== "owner")) expect(allowed(role, method, path, {})).toBe(false)
    expect(allowed(null, method, path, {})).toBe(false)
  })

  it("the copy refund request is logged under its own action name", () => {
    expect(matchRoute("POST", `/admin/octopay/main-store/copies/${COPY}/refund`).policy?.action).toBe("octopay.copy_refund_requested")
  })

  it("every /admin/octocart/forwarding route the installed plugin registers was reviewed for 0.9.7 and stays owner-only", () => {
    const pluginRoot = join(require.resolve("@octopay/medusa/package.json"), "..")
    const base = join(pluginRoot, ".medusa/server/src/api/admin/octocart/forwarding")
    const routes: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (name === "route.js") routes.push("/" + relative(base, dir).split(sep).join("/"))
      }
    }
    walk(base)
    // A route added by a later release fails here until reviewed. A narrower rule placed above the settings.edit
    // catch-all for /admin/octocart/* would change the permission asserted below and fail too.
    expect(routes.sort()).toEqual([
      "/", "/[referrer]/brand", "/[referrer]/cancel-key", "/[referrer]/cancels/[id]/resolve", "/[referrer]/catalog",
      "/[referrer]/catalog/accept", "/[referrer]/catalog/ceiling", "/[referrer]/catalog/keep", "/[referrer]/catalog/limits",
      "/[referrer]/catalog/stock-checked", "/[referrer]/catalog/sync", "/[referrer]/confirmation", "/[referrer]/feed-source", "/[referrer]/log",
      "/[referrer]/orders-key", "/[referrer]/refund-settings",
      "/[referrer]/returns/[id]/mark-paid", "/[referrer]/settings", "/[referrer]/stock-key", "/[referrer]/stock-settings", "/[referrer]/switch",
    ].sort())
    for (const route of routes) {
      const path = `/admin/octocart/forwarding${route === "/" ? "" : route.replace(/\[[^\]]+\]/g, "x1")}`
      for (const method of ["GET", "POST", "DELETE"]) {
        expect({ method, path, permissions: requiredPermissions(matchRoute(method, path), {}) }).toEqual({ method, path, permissions: ["settings.edit"] })
      }
    }
  })

  it("every other /admin/octocart address the installed plugin registers was reviewed for 0.9.7, with the permission it needs", () => {
    const base = join(require.resolve("@octopay/medusa/package.json"), "..", ".medusa/server/src/api/admin/octocart")
    const found = new Set<string>()
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (name === "route.js") {
          const route = "/" + relative(base, dir).split(sep).join("/")
          for (const [, method] of readFileSync(path, "utf8").matchAll(/exports\.(GET|POST|PUT|PATCH|DELETE) = /g)) {
            const needs = requiredPermissions(matchRoute(method, `/admin/octocart${route.replace(/\[[^\]]+\]/g, "x1")}`), {})
            found.add(`${method} ${route} ${needs}`)
          }
        }
      }
    }
    walk(base)
    // Several of these move money. One that a later release adds fails here until it is read and its permission is chosen.
    expect([...found].filter((line) => !line.includes(" /forwarding")).sort()).toEqual([
      "GET /private-brand settings.edit",
      "GET /refund-intents payments.refund",
      "GET /refund-intents/[id]/send-again settings.edit",
      "GET /self-setup settings.edit",
      "GET /setup settings.edit",
      "GET /source-orders/[id] settings.edit",
      "POST /connections/[id]/shipping-option settings.edit",
      "POST /onboarding/register settings.edit",
      "POST /onboarding/scope settings.edit",
      "POST /onboarding/terms settings.edit",
      "POST /payments/[id]/cancel payments.cancel_unpaid",
      "POST /payments/[id]/capture payments.capture",
      "POST /recovery-records/[id]/reconcile settings.edit",
      "POST /recovery-records/[id]/refund-captured settings.edit",
      "POST /recovery-records/[id]/resolve settings.edit",
      "POST /refund-intents payments.refund",
      "POST /refund-intents/[id]/cancel settings.edit",
      "POST /refund-intents/[id]/reconcile payments.refund",
      "POST /refund-intents/[id]/send-again settings.edit",
      "POST /self-setup settings.edit",
      "POST /setup settings.edit",
      "POST /source-orders/[id]/fulfillments orders.fulfil",
      "POST /source-orders/[id]/shipments orders.fulfil",
    ])
  })

  it("every /admin/octopay route the installed plugin registers was reviewed for 0.9.7", () => {
    const pluginRoot = join(require.resolve("@octopay/medusa/package.json"), "..")
    const base = join(pluginRoot, ".medusa/server/src/api/admin/octopay")
    const routes: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (name === "route.js") routes.push("/" + relative(base, dir).split(sep).join("/"))
      }
    }
    walk(base)
    // A route added by a later plugin release fails here until it is reviewed and given a policy (owner-only by default).
    expect(routes.sort()).toEqual([
      "/guarded-links", "/guarded-links/connect", "/guarded-links/rotate-key", "/main-store", "/main-store/cancel-key",
      "/main-store/copies/[id]", "/main-store/copies/[id]/cancel", "/main-store/copies/[id]/prices", "/main-store/copies/[id]/refund",
      "/main-store/copies/[id]/return", "/main-store/order-mirror", "/main-store/order-mirror/holds", "/main-store/orders",
      "/main-store/orders/[number]", "/main-store/orders/[number]/shipments",
      "/main-store/orders/[number]/shipments/[fulfillment_id]/tracking", "/main-store/products", "/media/storefronts", "/media/videos",
      "/media/videos/[id]/protection", "/modules", "/orders/[id]", "/orders/[id]/actions", "/orders/[id]/fulfillments/[fulfillment_id]/tracking",
      "/orders/[id]/ship-order", "/plugin-quote", "/served-pieces", "/status", "/stock-holds", "/stock-key", "/store-connection", "/store-pairing",
      "/stores", "/stores/[referrer]/products", "/substore-join", "/supply",
      "/supply/apply", "/supply/decisions", "/supply/plan", "/supply/reconcile", "/supply/release-stale", "/supply/reviews",
      "/system-check", "/tracking-health", "/updates", "/versions",
    ].sort())
    for (const route of routes) {
      const path = `/admin/octopay${route.replace(/\[[^\]]+\]/g, "x1")}`
      for (const method of ["GET", "POST", "DELETE"]) {
        // Owner decision 2026-12-07: GET status and GET versions are the read-only plugin status pages.
        if (method === "GET" && (route === "/status" || route === "/versions")) {
          expect(requiredPermissions(matchRoute(method, path), {})).toEqual(["payments.plugin_status_view"])
          continue
        }
        expect(requiredPermissions(matchRoute(method, path), {})).toContain("settings.edit")
      }
    }
  })
})
