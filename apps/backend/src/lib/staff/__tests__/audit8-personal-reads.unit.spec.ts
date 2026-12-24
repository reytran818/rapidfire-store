import { composedAccessSnapshot } from "./access-snapshot-fixture"
import { dirname, join } from "node:path"
import { existsSync, readFileSync } from "node:fs"
import { EventEmitter } from "node:events"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { staffGate } from "../gate"
import { forgetRole } from "../role-lookup"
import { ROLES } from "../roles"

// Access audit round 8. A staff account with no role reads no customer, order or payment data. These run the REAL
// staffGate on the paths Express routes to each handler (case, percent-escapes, trailing slashes and query strings
// included) for users and secret API keys, in both STAFF_UNASSIGNED_ACCESS modes, and run Medusa's installed
// /admin/search handler behind it to show what a caller that passes would receive.
jest.setTimeout(60_000)

const medusa = join(dirname(require.resolve("@medusajs/medusa/package.json")), "dist")
const searchRoute = join(medusa, "api/admin/search/route.js")

const ROWS = {
  order: [{ id: "order_test", display_id: 1, email: "buyer@example.com" }],
  customer: [{ id: "cus_test", email: "buyer@example.com", first_name: "Test", last_name: "Buyer" }],
  user: [{ id: "user_other", email: "staff@example.com", first_name: "Staff", last_name: "Member" }],
}

type Actor = { kind: "user" | "api-key"; role: string | null }

function scopeFor(actor: Actor, graph: jest.Mock) {
  const service = {
    listStaffApiKeyRoles: async () => (actor.role ? [{ role: actor.role }] : []),
    pendingStaffAccount: async () => null,
    staffAccessSnapshot: (id: string) => composedAccessSnapshot(() => service)(id),
    listStaffRoleAssignments: async () => (actor.role ? [{ role: actor.role }] : []),
    listUsers: async () => [{ id: "user_test" }],
    createStaffAuditEntries: async () => ({ id: "audit_test" }),
  }
  return {
    resolve: (key: string, opts?: { allowUnregistered?: boolean }) => {
      if (key === ContainerRegistrationKeys.QUERY) return { graph }
      if (key === Modules.SEARCH && opts?.allowUnregistered) return undefined
      return service
    },
  }
}

async function request(actor: Actor, method: string, url: string, mode: "read_only" | "full" = "read_only") {
  const saved = process.env.STAFF_UNASSIGNED_ACCESS
  if (mode === "full") process.env.STAFF_UNASSIGNED_ACCESS = "full"
  else delete process.env.STAFF_UNASSIGNED_ACCESS
  try {
    forgetRole()
    const graph = jest.fn(async ({ entity }: { entity: keyof typeof ROWS }) => ({ data: ROWS[entity] ?? [], metadata: { count: 1, skip: 0, take: 20 } }))
    const req = {
      method, originalUrl: url, url, query: {}, params: {}, body: undefined,
      validatedQuery: {}, queryConfig: { fields: [], pagination: { skip: 0, take: 20 } },
      scope: scopeFor(actor, graph), headers: {}, socket: { remoteAddress: "127.0.0.1" },
      auth_context: { actor_id: actor.kind === "user" ? "user_test" : "apk_test", actor_type: actor.kind },
    }
    let body: unknown
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200, writableFinished: true, locals: {},
      json: jest.fn((b: unknown) => { body = b; return res }), status: jest.fn(), end: () => undefined,
    })
    res.status.mockReturnValue(res)
    let error: unknown
    let passed = false
    await staffGate(req as never, res as never, ((err?: unknown) => { if (err) error = err; else passed = true }) as never)
    if (passed && url.split("?")[0].toLowerCase().replace(/\/+$/, "") === "/admin/search") {
      await require(searchRoute).GET(req, res)
    }
    return { passed, error, body, graph }
  } finally {
    if (saved === undefined) delete process.env.STAFF_UNASSIGNED_ACCESS
    else process.env.STAFF_UNASSIGNED_ACCESS = saved
  }
}

// Spellings Express routes to the same core handler (it matches case-insensitively, decodes escapes, ignores one
// trailing slash and the query string).
const SEARCH_URLS = [
  "/admin/search", "/admin/search?entity=customer&limit=50&offset=0", "/admin/search?entity=order", "/admin/search/",
  "/admin/SEARCH", "/admin/Search?q=a", "/admin/%73earch", "/admin/%53EARCH?entity=user",
]
const STAGE_URLS = ["/admin/staff/order-stages?late_hours=1", "/admin/staff/orders/stages", "/admin/staff/ORDER-STAGES", "/admin/staff/orders/%73tages/"]
// The sweep's other members: core handlers that forward the caller's field projection and reach orders, fulfillments
// (delivery addresses) or refunds; and the listing drafts, which name staff members by email.
const CLASS_URLS = [
  "/admin/shipping-options?fields=*fulfillments.delivery_address", "/admin/shipping-options/so_test",
  "/admin/shipping-option-types", "/admin/fulfillment-sets/fuset_test", "/admin/fulfillment-sets/fuset_test/service-zones/serzo_test",
  "/admin/fulfillment-providers?fields=*locations.sales_channels.orders", "/admin/refund-reasons?fields=*refunds",
  "/admin/refund-reasons/refr_test", "/admin/translations/entities?type=order", "/admin/translations",
  "/admin/listing-assistant/generations", "/admin/listing-assistant/generations/lgen_test",
]
const PERSONAL_URLS = [...SEARCH_URLS, ...STAGE_URLS, ...CLASS_URLS]

const forbidden = (error: unknown) => (error as { type?: string } | undefined)?.type

describe("access audit round 8: a role-less account reads no customer, order, payment or staff personal data", () => {
  it("Medusa's installed /admin/search answers GET only (HEAD rides on GET), so the GET/HEAD policy covers every method", () => {
    const text = readFileSync(searchRoute, "utf8")
    expect([...new Set([...text.matchAll(/exports\.(GET|POST|PUT|PATCH|DELETE)\s*=/g)].map((m) => m[1]))]).toEqual(["GET"])
    expect(existsSync(join(medusa, "api/admin/search/[id]/route.js"))).toBe(false)
  })

  it.each(PERSONAL_URLS)("a role-less user is refused GET and HEAD %s (read_only mode)", async (url) => {
    for (const method of ["GET", "HEAD"]) {
      const r = await request({ kind: "user", role: null }, method, url)
      expect(`${method} ${url} ${r.passed} ${forbidden(r.error)}`).toBe(`${method} ${url} false forbidden`)
      expect(r.graph).not.toHaveBeenCalled()
    }
  })

  it.each(SEARCH_URLS)("an unknown role key, every agent role and the allow-list roles are refused %s", async (url) => {
    for (const role of ["superuser", "desk", "catalog", "marketing", "growth", "content", "integration"]) {
      for (const kind of ["user", "api-key"] as const) {
        const r = await request({ kind, role }, "GET", url)
        expect(`${kind}:${role} ${r.passed}`).toBe(`${kind}:${role} false`)
        expect(r.graph).not.toHaveBeenCalled()
      }
    }
  })

  it.each([...STAGE_URLS, ...CLASS_URLS])("API keys assigned a role without customers.view are refused %s", async (url) => {
    for (const role of ["desk", "catalog", "marketing", "growth", "content", "integration", "superuser"]) {
      // The catalog role holds listing.read on purpose (it uses the listing assistant); listing drafts stay open to it.
      if (role === "catalog" && url.startsWith("/admin/listing-assistant")) continue
      const r = await request({ kind: "api-key", role }, "GET", url)
      expect(`${role} ${r.passed}`).toBe(`${role} false`)
    }
  })

  it("owner, manager and every role holding admin.read + customers.view reach /admin/search and get the handler's results", async () => {
    for (const role of ["owner", "manager", "fulfilment", "support", "accountant"]) {
      for (const kind of ["user", "api-key"] as const) {
        const r = await request({ kind, role }, "GET", "/admin/search?entity=customer")
        expect(`${kind}:${role} ${r.passed}`).toBe(`${kind}:${role} true`)
        expect(r.graph).toHaveBeenCalled()
        expect(JSON.stringify(r.body)).toContain("buyer@example.com")
      }
    }
  })

  it("the stage reports and the sweep's class members stay open to owner, manager, fulfilment, support and accountant", async () => {
    for (const url of [...STAGE_URLS, ...CLASS_URLS.filter((u) => !u.startsWith("/admin/listing-assistant"))]) {
      for (const role of ["owner", "manager", "fulfilment", "support", "accountant"]) {
        const r = await request({ kind: "user", role }, "GET", url)
        expect(`${url} ${role} ${r.passed}`).toBe(`${url} ${role} true`)
      }
    }
    // Listing drafts keep their own key (listing.read): the catalog role and the roles that held it before keep them.
    for (const role of ["owner", "manager", "fulfilment", "support", "accountant", "catalog"]) {
      expect((await request({ kind: "user", role }, "GET", "/admin/listing-assistant/generations")).passed).toBe(true)
    }
  })

  it("the desk role keeps its parked stage-report denial (it never held admin.read)", async () => {
    for (const url of STAGE_URLS) expect((await request({ kind: "user", role: "desk" }, "GET", url)).passed).toBe(false)
  })

  // STAFF_UNASSIGNED_ACCESS=full is the documented, explicit, unsafe opt-out: it restores full access to role-less
  // users, these routes included. Pinned so the behaviour is visible; changing it is an owner decision.
  it("under the explicit STAFF_UNASSIGNED_ACCESS=full opt-out a role-less user has full access, as documented", async () => {
    const r = await request({ kind: "user", role: null }, "GET", "/admin/search?entity=customer", "full")
    expect(r.passed).toBe(true)
  })

  it("every assigned role answers the same in both modes (the mode changes only role-less users)", async () => {
    for (const role of ROLES) {
      for (const url of ["/admin/search", "/admin/staff/order-stages", "/admin/shipping-options"]) {
        const a = await request({ kind: "user", role }, "GET", url, "read_only")
        const b = await request({ kind: "user", role }, "GET", url, "full")
        expect(`${role} ${url} ${a.passed}`).toBe(`${role} ${url} ${b.passed}`)
      }
    }
  })

  // Owner question S9 (open): a secret API key with NO role assignment keeps the full access it had. Pinned here so
  // that the day the owner answers S9 this test is changed on purpose, not by accident.
  it("an unassigned secret API key still has full access (owner question S9, open)", async () => {
    for (const mode of ["read_only", "full"] as const) {
      expect((await request({ kind: "api-key", role: null }, "GET", "/admin/search", mode)).passed).toBe(true)
    }
  })
})
