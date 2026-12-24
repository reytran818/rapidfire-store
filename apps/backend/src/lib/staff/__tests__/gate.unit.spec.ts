import { EventEmitter } from "node:events"
import { alertLargeMoney, alertRoleChange, alertSettings, isLargeMoneyAction } from "../alerts"
import { annotateAudit, denialMessage, staffGate } from "../gate"
import { forgetRole, roleOf } from "../role-lookup"
import { composedAccessSnapshot } from "./access-snapshot-fixture"

jest.mock("../alerts", () => ({
  ...jest.requireActual("../alerts"),
  alertLargeMoney: jest.fn(),
  alertRoleChange: jest.fn(),
}))

type Entry = Record<string, unknown>

function fakeScope(roles: Record<string, string | null>, live = true, paymentError?: Error, keyRole?: string, providerId?: string) {
  const entries: Entry[] = []
  const service = {
    listStaffApiKeyRoles: async () => keyRole ? [{ role: keyRole }] : [],
    pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async (filter: { user_id: string }) => (roles[filter.user_id] ? [{ user_id: filter.user_id, role: roles[filter.user_id] }] : []),
    createStaffAuditEntries: async (row: Entry) => {
      entries.push(row)
      return { id: `stfaud_${entries.length}` }
    },
  }
  const payment = {
    retrievePayment: async () => {
      if (paymentError) {
        throw paymentError
      }
      return { amount: 750, provider_id: providerId }
    },
  }
  const scope = { resolve: (key: string) => (key === "staff" ? service : key === "user" ? { listUsers: async () => live ? [{ id: "user_1" }] : [] } : key === "payment" ? payment : { error: () => undefined, warn: () => undefined, info: () => undefined }) }
  return { entries, scope }
}

function run(opts: { method: string; url: string; body?: unknown; actor?: string | null; actorType?: string; roles?: Record<string, string | null>; status?: number; live?: boolean; paymentError?: Error; keyRole?: string; providerId?: string }) {
  forgetRole()
  const { scope, entries } = fakeScope(opts.roles ?? {}, opts.live ?? true, opts.paymentError, opts.keyRole, opts.providerId)
  const res = Object.assign(new EventEmitter(), { statusCode: opts.status ?? 200, writableFinished: true, locals: {}, end: () => undefined, json: (b: unknown) => b }) as never
  const req = {
    method: opts.method,
    originalUrl: opts.url,
    url: opts.url,
    body: opts.body,
    scope,
    headers: {},
    socket: { remoteAddress: "127.0.0.1" },
    auth_context: opts.actor === null ? undefined : { actor_id: opts.actor ?? "user_1", actor_type: opts.actorType ?? "user" },
  } as never
  const errors: unknown[] = []
  let passed = false
  return staffGate(req, res, ((err?: unknown) => {
    if (err) errors.push(err)
    else passed = true
  }) as never).then(async () => {
    return { errors, passed, entries, res: res as unknown as EventEmitter & { statusCode: number; writableFinished: boolean; locals: Record<string, unknown>; end: () => unknown; json: (b: unknown) => unknown } }
  })
}

// The log row is written after the response finishes: wait for it instead of guessing a tick count (slow CI boxes).
const flush = () => new Promise((r) => setTimeout(r, 50))

jest.setTimeout(30_000)

describe("staffGate", () => {
  it("lets catalog preview, apply and replay stock imports, read redacted history and download stock templates", async () => {
    const stored = {
      import_id: "stimp_test", status: "applied", changes: [{ delta: 4, cost: { total_micro: 9000, supplier: "Private farm" } }],
      import: { plan: { rows: [{ input: { quantity: 4, cost: "9", cost_unit: "g", supplier: "Private farm" }, cost: { entered: "9" } }] }, applied: { changes: [{ delta: 4, cost: { total_micro: 9000 } }] } },
    }
    for (const actorType of ["user", "api-key"]) {
      for (const [method, url] of [
        ["POST", "/admin/inventory-ops/restock/preview"],
        ["POST", "/admin/inventory-ops/restock/apply"],
        ["POST", "/admin/inventory-ops/restock/stimp_test/rollback"],
        ["GET", "/admin/inventory-ops/restock"],
        ["GET", "/admin/inventory-ops/restock/stimp_test"],
        ["GET", "/ADMIN/INVENTORY-OPS/RESTOCK/stimp_test"],
        ["POST", "/ADMIN/INVENTORY-OPS/RESTOCK/APPLY"],
        ["GET", "/admin/inventory-ops/%72estock/stimp_test"],
        ["GET", "/admin//inventory-ops/restock/stimp_test"],
        ["HEAD", "/admin/inventory-ops/restock/stimp_test"],
        ["GET", "/admin/inventory-ops/restock/stock.csv"],
        ["HEAD", "/admin/inventory-ops/restock/stock.csv"],
      ]) {
        const r = await run({ method, url, actorType, roles: { user_1: "catalog" }, keyRole: "catalog" })
        expect({ method, url, errors: r.errors, passed: r.passed }).toMatchObject({ passed: true, errors: [] })
        const json = r.res.json(stored)
        expect(JSON.stringify(json)).not.toMatch(/cost|supplier|Private farm|9000/)
        expect(json).toMatchObject({ import_id: "stimp_test", changes: [{ delta: 4 }] })
      }
    }
    expect(stored.changes[0].cost.total_micro).toBe(9000)
    const manager = await run({ method: "POST", url: "/admin/inventory-ops/restock/apply", roles: { user_1: "manager" } })
    expect(manager.res.json(stored)).toEqual(stored)
  })

  it("refuses a route the role lacks the permission for (403) and logs the refusal", async () => {
    const r = await run({ method: "POST", url: "/admin/cashapp/payments/capay_01ABCDEFGHJKMNPQ/capture", roles: { user_1: "support" } })
    expect(r.passed).toBe(false)
    expect((r.errors[0] as { type: string; message: string }).type).toBe("forbidden")
    expect((r.errors[0] as Error).message).toMatch(/Support.*Mark a Cash App order paid/)
    expect(r.entries).toHaveLength(1)
    expect(r.entries[0]).toMatchObject({ action: "access.denied", outcome: "denied", actor_id: "user_1", actor_role: "support", status_code: 403 })
  })

  it("lets an allowed role through and writes ONE activity row when the response finishes", async () => {
    const r = await run({
      method: "POST",
      url: "/admin/cashapp/payments/capay_01ABCDEFGHJKMNPQ/capture?x=secret@example.com",
      body: { amount_received: "54.98", note: "paid by jane@example.com" },
      roles: { user_1: "manager" },
    })
    expect(r.passed).toBe(true)
    r.res.emit("finish")
    await flush()
    await flush()
    expect(r.entries).toHaveLength(1)
    const row = r.entries[0]
    expect(row).toMatchObject({ action: "cashapp.mark_paid", outcome: "ok", actor_role: "manager", target_type: "cashapp_payment", amount: 54.98, path: "/admin/cashapp/payments/:id/capture" })
    expect(JSON.stringify(row)).not.toMatch(/example\.com|secret|jane/)
  })

  it("a user with no role (an accepted invite) is read-only: refused a write, allowed an ordinary read", async () => {
    const w = await run({ method: "POST", url: "/admin/cashapp/payments/capay_01ABCDEFGHJKMNPQ/capture", roles: {} })
    expect(w.passed).toBe(false)
    const r = await run({ method: "GET", url: "/admin/products", roles: {} })
    expect(r.passed).toBe(true)
    // Orders hold personal data: closed until a role is assigned.
    expect((await run({ method: "GET", url: "/admin/orders", roles: {} })).passed).toBe(false)
  })

  it("an account that existed before the gate (legacy_full) keeps full access", async () => {
    const r = await run({ method: "POST", url: "/admin/cashapp/payments/capay_01ABCDEFGHJKMNPQ/capture", roles: { user_1: "legacy_full" } })
    expect(r.passed).toBe(true)
  })

  it("a failed request is logged as failed, not ok", async () => {
    const r = await run({ method: "POST", url: "/admin/orders/order_01ABCDEFGHJKMNPQ/cancel", roles: { user_1: "owner" }, status: 409 })
    r.res.emit("finish")
    await flush()
    await flush()
    expect(r.entries[0]).toMatchObject({ outcome: "failed", status_code: 409 })
  })

  it("reads of ordinary screens are neither refused nor logged", async () => {
    const r = await run({ method: "GET", url: "/admin/orders", roles: { user_1: "support" } })
    expect(r.passed).toBe(true)
    r.res.emit("finish")
    await flush()
    expect(r.entries).toHaveLength(0)
  })

  it("a gated read is refused for a role without the permission", async () => {
    const r = await run({ method: "GET", url: "/admin/affiliates", roles: { user_1: "support" } })
    expect(r.passed).toBe(false)
  })

  it("a route that annotates its audit row replaces the generic summary (one row, not two)", async () => {
    const r = await run({ method: "POST", url: "/admin/staff/roles/user_01ABCDEFGHJKMNPQ", body: { role: "owner" }, roles: { user_1: "owner" } })
    annotateAudit(r.res as never, { summary: "role none -> Owner", changes: { before: { role: null }, after: { role: "owner" } } })
    r.res.emit("finish")
    await flush()
    await flush()
    expect(r.entries).toHaveLength(1)
    expect(r.entries[0]).toMatchObject({ action: "staff.role_changed", summary: "role none -> Owner" })
  })

  it("fails closed (401) for an /admin route that reaches the gate with no actor", async () => {
    // Medusa authenticates every /admin route except those that export AUTHENTICATE = false. Such a route reaches
    // this gate with no actor; only the routes Medusa itself leaves public may pass.
    for (const [method, url] of [
      ["POST", "/admin/orders/x/cancel"],
      ["GET", "/admin/octopay/status"],
      ["GET", "/ADMIN/OCTOPAY/STATUS"],
      ["GET", "/admin/octopay/main-store/cancel-key"],
      ["POST", "/admin/octopay/main-store/cancel-key"],
      ["DELETE", "/admin/octopay/main-store/cancel-key"],
      ["GET", "/admin/octopay/main-store/copies/x/cancel"],
      ["POST", "/admin/octopay/main-store/copies/x/refund"],
      ["GET", "/admin/feature-flags/extra"],
      ["POST", "/admin/feature-flags"],
      ["GET", "/admin/invites/accept"],
      ["GET", "/admin/products"],
    ]) {
      const r = await run({ method, url, actor: null })
      expect(r.passed).toBe(false)
      expect(r.errors[0]).toMatchObject({ type: "unauthorized" })
      expect(r.entries).toHaveLength(0)
    }
  })

  it("lets the routes Medusa leaves public through with no actor, and nothing else", async () => {
    for (const [method, url] of [
      ["GET", "/admin/feature-flags"],
      ["GET", "/admin/feature-flags/"],
      ["GET", "/admin/feature-flags?x=1"],
      ["POST", "/admin/invites/accept"],
      ["POST", "/admin/invites/accept?token=t"],
      ["OPTIONS", "/admin/octopay/status"],
    ]) {
      const r = await run({ method, url, actor: null })
      expect(r.errors).toEqual([])
      expect(r.passed).toBe(true)
    }
  })

  it("an unknown stored role is treated as no access, not as owner", async () => {
    const r = await run({ method: "POST", url: "/admin/promotions", roles: { user_1: "superuser" } })
    expect(r.passed).toBe(false)
  })

  it("the refusal message names the role and the thing, and points to the right people", () => {
    expect(denialMessage("support", "prices.edit")).toMatch(/Support/)
    expect(denialMessage(null, "staff.manage")).toMatch(/your account/)
  })
})

describe("alert thresholds", () => {
  it("defaults: $500 money action, 5 failed logins in 15 minutes", () => {
    expect(alertSettings({})).toEqual({ moneyThreshold: 500, loginFailureLimit: 5, loginFailureWindowMinutes: 15 })
  })

  it("reads overrides, ignores garbage, 0 turns money alerts off", () => {
    const s = alertSettings({ STAFF_MONEY_ALERT_THRESHOLD: "0", STAFF_LOGIN_FAILURE_LIMIT: "x", STAFF_LOGIN_FAILURE_WINDOW_MINUTES: "30" })
    expect(s).toEqual({ moneyThreshold: 0, loginFailureLimit: 5, loginFailureWindowMinutes: 30 })
    expect(isLargeMoneyAction(1000, s.moneyThreshold)).toBe(false)
  })

  it("alerts at or above the threshold only", () => {
    expect(isLargeMoneyAction(500, 500)).toBe(true)
    expect(isLargeMoneyAction(499.99, 500)).toBe(false)
    expect(isLargeMoneyAction(null, 500)).toBe(false)
  })
})

describe("security review fixes", () => {
  it("keeps sensitive monitoring and settings owner-only", async () => {
    for (const [method, url] of [
      ["GET", "/admin/invites"],
      ["GET", "/admin/invites/invite_01ABCDEFGHJKMNPQ"],
      ["GET", "/admin/workflows-executions"],
      ["GET", "/admin/api-keys"],
      ["POST", "/admin/octocart/setup"],
      ["POST", "/admin/octocart/onboarding/register"],
      ["POST", "/admin/octocart/connections/x/shipping-option"],
    ] as const) {
      const denied = await run({ method, url, roles: { user_1: "manager" } })
      expect(`${method} ${url} passed=${denied.passed}`).toBe(`${method} ${url} passed=false`)
      const ok = await run({ method, url, roles: { user_1: "owner" } })
      expect(ok.passed).toBe(true)
    }
  })

  it("an invited account (no role) cannot read an invite token either", async () => {
    const r = await run({ method: "GET", url: "/admin/invites", roles: {} })
    expect(r.passed).toBe(false)
  })

  it("a client that hangs up still leaves an 'aborted' row, once, and a money alert path", async () => {
    forgetRole()
    const { scope, entries } = fakeScope({ user_1: "manager" })
    const res = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: false, locals: {}, end: () => undefined, json: (b: unknown) => b }) as never
    const req = {
      method: "POST",
      originalUrl: "/admin/cashapp/payments/capay_01ABCDEFGHJKMNPQ/capture",
      url: "/admin/cashapp/payments/capay_01ABCDEFGHJKMNPQ/capture",
      body: { amount_received: "12.00" },
      scope,
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
      auth_context: { actor_id: "user_1", actor_type: "user" },
    } as never
    await staffGate(req, res, (() => undefined) as never)
    ;(res as unknown as EventEmitter).emit("close")
    ;(res as unknown as EventEmitter).emit("close")
    await flush()
    expect(entries).toHaveLength(0)
    ;(res as unknown as { end: () => unknown }).end()
    await flush()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ action: "cashapp.mark_paid", outcome: "aborted", status_code: null, amount: 12 })
  })

  it("a normal response followed by close writes one row, not two", async () => {
    const r = await run({ method: "POST", url: "/admin/orders/order_01ABCDEFGHJKMNPQ/cancel", roles: { user_1: "owner" } })
    r.res.emit("finish")
    r.res.emit("close")
    await flush()
    await flush()
    expect(r.entries).toHaveLength(1)
    expect(r.entries[0]).toMatchObject({ outcome: "ok" })
  })

  it("secret API keys keep the access they had; they are not locked out by the gate", async () => {
    forgetRole()
    const { scope } = fakeScope({})
    const res = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: true, locals: {}, end: () => undefined, json: (b: unknown) => b }) as never
    let passed = false
    await staffGate(
      { method: "POST", originalUrl: "/admin/promotions", url: "/admin/promotions", body: {}, scope, headers: {}, socket: {}, auth_context: { actor_id: "apk_1", actor_type: "api-key" } } as never,
      res,
      (() => {
        passed = true
      }) as never
    )
    expect(passed).toBe(true)
  })
})


describe("staff re-review regressions", () => {
  beforeEach(() => jest.clearAllMocks())

  it.each(["/admin/orders", "/admin/customers", "/admin/staff/me", "/admin/users/user_1"])("denies a deleted user's existing token on %s", async (url) => {
    const r = await run({ method: "GET", url, live: false })
    expect(r.passed).toBe(false)
    expect((r.errors[0] as { type: string }).type).toBe("unauthorized")
  })

  it("checks live user existence even with a cached full-access role", async () => {
    const r = await run({ method: "GET", url: "/admin/orders", roles: { user_1: "owner" } })
    expect(r.passed).toBe(true)
    const { scope } = fakeScope({ user_1: "owner" }, false)
    await expect(roleOf(scope as never, "user_1")).rejects.toMatchObject({ type: "unauthorized" })
  })

  it("retains late role annotations and alerts after a disconnect", async () => {
    const r = await run({ method: "POST", url: "/admin/staff/roles/user_2", body: { role: "owner" }, roles: { user_1: "owner" } })
    r.res.writableFinished = false
    r.res.emit("close")
    await flush()
    expect(r.entries).toHaveLength(0)
    annotateAudit(r.res as never, {
      changes: { before: { role: "support" }, after: { role: "owner" } },
      roleChange: { targetUserId: "user_2", from: "support", to: "owner" },
    })
    r.res.end()
    r.res.emit("close")
    await flush()
    expect(r.entries).toHaveLength(1)
    expect(r.entries[0]).toMatchObject({ outcome: "aborted", status_code: null, changes: { before: { role: "support" }, after: { role: "owner" } } })
    expect(alertRoleChange).toHaveBeenCalledTimes(1)
    expect(alertRoleChange).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ from: "support", to: "owner" }))
  })

  it.each(["capture", "refund"])("logs and alerts the server amount for a full %s, including fields=id", async (action) => {
    const r = await run({ method: "POST", url: `/admin/payments/pay_01ABCDEFGHJKMNPQ/${action}?fields=id`, body: {}, roles: { user_1: "manager" } })
    expect(r.passed).toBe(true)
    r.res.json({ payment: { id: "pay_01ABCDEFGHJKMNPQ" } })
    r.res.emit("finish")
    await flush()
    expect(r.entries[0]).toMatchObject({ amount: 750, outcome: "ok" })
    expect(alertLargeMoney).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ amount: 750 }))
  })

  it("keeps an explicit partial capture amount rather than the full payment amount", async () => {
    const r = await run({ method: "POST", url: "/admin/payments/pay_01ABCDEFGHJKMNPQ/capture", body: { amount: 25 }, roles: { user_1: "manager" } })
    r.res.emit("finish")
    await flush()
    expect(r.entries[0]).toMatchObject({ amount: 25 })
    expect(alertLargeMoney).not.toHaveBeenCalled()
  })

  it.each(["capture", "refund"])("logs one failed full %s attempt when the payment lookup rejects", async (action) => {
    const error = new Error("Payment not found")
    const r = await run({ method: "POST", url: `/admin/payments/pay_01ABCDEFGHJKMNPQ/${action}`, body: {}, roles: { user_1: "manager" }, paymentError: error })
    expect(r.passed).toBe(false)
    expect(r.errors).toEqual([error])
    expect(r.entries).toHaveLength(0)
    // Medusa's error handler ends the response after next(error).
    r.res.statusCode = 404
    r.res.json({ message: "Payment not found" })
    r.res.end()
    r.res.emit("finish")
    r.res.emit("close")
    await flush()
    expect(r.entries).toHaveLength(1)
    expect(r.entries[0]).toMatchObject({ action: action === "capture" ? "payments.captured" : "payments.refunded", outcome: "failed", status_code: 404, amount: null, actor_id: "user_1", actor_role: "manager", target_type: "payment", target_id: "pay_01ABCDEFGHJKMNPQ" })
    expect(alertLargeMoney).not.toHaveBeenCalled()
  })
})

const runnerPaths = [
  "/admin/workflows-executions",
  "/admin/workflows-executions/update-users-workflow/run",
  "/admin/workflows-executions/delete-user/run",
  "/admin/workflows-executions/remove-user-account/run",
  "/admin/workflows-executions/accept-invite-workflow/run",
  "/admin/workflows-executions/create-users-workflow/run",
  "/admin/workflows-executions/create-user-account/steps/success",
  "/admin/workflows-executions/accept-invite-workflow/steps/failure",
  "/admin/workflows-executions/future-workflow/cancel",
  "/ADMIN/WORKFLOWS-EXECUTIONS/delete-user/run/",
  "/admin/%77orkflows-executions/delete-user/run?fields=id",
]

it.each(runnerPaths.flatMap((url) => ["POST", "PUT", "PATCH", "DELETE"].map((method) => [method, url])))("blocks unrestricted %s %s even for an owner", async (method, url) => {
  const r = await run({ method, url, roles: { user_1: "owner" }, body: { input: { updates: [{ id: "user_1", metadata: { status: "DEACTIVATED" } }] } } })
  expect(r.passed).toBe(false)
  expect(r.errors[0]).toMatchObject({ type: "forbidden" })
  expect(r.entries).toHaveLength(1)
  expect(r.entries[0]).toMatchObject({ action: "access.denied", outcome: "denied", status_code: 403 })
})

it.each(["user", "api-key", "unregistered"])("blocks workflow mutation for %s credentials", async (actorType) => {
  const r = await run({ method: "POST", url: "/admin/workflows-executions/accept-invite-workflow/steps/failure", actorType, actor: actorType === "unregistered" ? null : "credential", roles: { credential: "legacy_full" } })
  expect(r.passed).toBe(false)
  expect(r.errors[0]).toMatchObject({ type: "forbidden" })
})

describe("offboarding and late audit regressions", () => {
  it("denies a deleted user's existing token even when no assignment remains", async () => {
    forgetRole()
    const { scope } = fakeScope({})
    const resolve = scope.resolve
    scope.resolve = ((key: string) => key === "user" ? { listUsers: async () => [] } : resolve(key)) as typeof scope.resolve
    let error: any
    let passed = false
    const res = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: true, locals: {}, json: (b: unknown) => b })
    await staffGate({ method: "GET", originalUrl: "/admin/customers", url: "/admin/customers", body: {}, scope, headers: {}, socket: {}, auth_context: { actor_id: "deleted_user", actor_type: "user" } } as never, res as never, ((e: unknown) => { error = e; passed = !e }) as never)
    expect(passed).toBe(false)
    expect(error.type).toBe("unauthorized")
  })

  it("keeps an aborted role request open for annotations arriving after disconnect", async () => {
    const r = await run({ method: "POST", url: "/admin/staff/roles/user_target", roles: { user_1: "owner" } })
    ;(r.res as any).writableFinished = false
    r.res.emit("close")
    await flush()
    annotateAudit(r.res as never, { summary: "role granted after disconnect", changes: { before: { role: null }, after: { role: "owner" } } })
    r.res.emit("finish")
    await flush()
    expect(r.entries).toHaveLength(1)
    expect(r.entries[0]).toMatchObject({ outcome: "aborted", summary: "role granted after disconnect", changes: { before: { role: null }, after: { role: "owner" } } })
  })

  it.each(["capture", "refund"])("reads the actual %s amount from payment state when body amount is omitted", async (action) => {
    const r = await run({ method: "POST", url: `/admin/payments/pay_test/${action}`, body: {}, roles: { user_1: "manager" } })
    ;(r.res as any).json({ payment: { amount: 750, captures: [{ amount: 750 }], refunds: [{ amount: 750 }] } })
    r.res.emit("finish")
    await flush()
    expect(r.entries[0]).toMatchObject({ amount: 750 })
  })
})

describe("integration key gate", () => {
  const allowed = ["/admin/users/me", "/admin/staff/me", "/admin/products?fields=*variants,*variants.prices,*variants.inventory_items.inventory.location_levels", "/admin/stock-locations", "/admin/regions", "/admin/price-lists", "/admin/reporting-bridge/totals?start=2026-10-10T00:00:00Z&end=2026-10-11T00:00:00Z"]
  it.each(allowed)("allows the catalogue contract GET %s", async (url) => {
    const r = await run({ method: "GET", url, actorType: "api-key", actor: "apk_test", keyRole: "integration" })
    expect(r.passed).toBe(true)
  })
  it.each(["/admin/orders", "/admin/customers", "/admin/payments", "/admin/exports/orders", "/admin/reports/sales", "/admin/staff/roles", "/admin/products/prod_test", "/admin/users", "/admin/future-route", "/admin/products/../orders"])("refuses GET %s", async (url) => {
    const r = await run({ method: "GET", url, actorType: "api-key", actor: "apk_test", keyRole: "integration" })
    expect(r.passed).toBe(false)
    expect(r.errors[0]).toMatchObject({ type: "forbidden" })
  })
  it.each(["HEAD", "POST", "PUT", "PATCH", "DELETE"])("refuses %s even on an allowed path", async (method) => {
    const r = await run({ method, url: "/admin/products", actorType: "api-key", actor: "apk_test", keyRole: "integration" })
    expect(r.passed).toBe(false)
    expect(r.errors[0]).toMatchObject({ type: "forbidden" })
  })
  it("refuses a raw strain-profile product read, which would expose placeholder potency (finding 3)", async () => {
    const r = await run({ method: "GET", url: "/admin/products?fields=*strain_profile", actorType: "api-key", actor: "apk_test", keyRole: "integration" })
    expect(r.passed).toBe(false)
    expect(r.errors[0]).toMatchObject({ type: "forbidden" })
  })
  it("enforces ordinary assigned roles on keys and fails closed for unknown roles", async () => {
    expect((await run({ method: "POST", url: "/admin/products", actorType: "api-key", keyRole: "accountant" })).passed).toBe(false)
    expect((await run({ method: "GET", url: "/admin/products", actorType: "api-key", keyRole: "unknown" })).passed).toBe(false)
    // Owner decision 2026-12-04 (staff self-read): the caller's own record stays readable, nothing else.
    expect((await run({ method: "GET", url: "/admin/users/me", actorType: "api-key", keyRole: "unknown" })).passed).toBe(true)
  })
})

describe("content role gate", () => {
  const user = (method: string, url: string) => run({ method, url, roles: { user_1: "content" } })
  it.each(["/admin/content/products", "/admin/catalog-health", "/admin/inventory-ops/products/prod_01ABCDEFGH/stock"])("lets a content user read %s", async (url) => {
    expect((await user("GET", url)).passed).toBe(true)
  })
  it.each(["/admin/orders", "/admin/customers", "/admin/payments", "/admin/uploads", "/admin/exports/customers", "/admin/products?fields=*strain_profile", "/admin/products?limit=5", "/admin/lab-data/products", "/admin/deals-fees/settings", "/admin/deals-fees/deals", "/admin/lab-data/import"])("refuses a content user GET %s and logs the refusal", async (url) => {
    const r = await user("GET", url)
    expect(r.passed).toBe(false)
    expect(r.errors[0]).toMatchObject({ type: "forbidden" })
    expect(r.entries[0]).toMatchObject({ action: "access.denied" })
  })
  it("lets a content user run the dry-run copy check", async () => {
    expect((await user("POST", "/admin/content/compliance-check")).passed).toBe(true)
  })
  it.each([["PATCH", "/admin/lab-data/products/prod_01ABCDEFGH"], ["POST", "/admin/products/prod_01ABCDEFGH"], ["POST", "/admin/uploads"], ["DELETE", "/admin/products/prod_01ABCDEFGH"]])("refuses a content user %s %s", async (method, url) => {
    const r = await user(method, url)
    expect(r.passed).toBe(false)
    expect(r.errors[0]).toMatchObject({ type: "forbidden" })
  })
  it("applies the same limits to a content API key", async () => {
    expect((await run({ method: "GET", url: "/admin/content/products", actorType: "api-key", actor: "apk_test", keyRole: "content" })).passed).toBe(true)
    expect((await run({ method: "GET", url: "/admin/orders", actorType: "api-key", actor: "apk_test", keyRole: "content" })).passed).toBe(false)
  })
})

it("registers the staff gate for HEAD so Express cannot bypass integration restrictions", () => {
  const { staffRoutes } = require("../routes")
  expect(staffRoutes.find((route: { matcher: string }) => route.matcher === "/admin/*").methods).toContain("HEAD")
})

it.each(["capture", "refund"].flatMap((action) => ["demotion", "deletion", "deactivation", "key-integration", "key-accountant", "key-unknown"].map((change) => [action, change])))
("rechecks after a delayed full %s lookup and refuses caller %s", async (action, change) => {
  forgetRole()
  let release!: (value: { amount: number }) => void
  let started!: () => void
  const lookupStarted = new Promise<void>((resolve) => { started = resolve })
  const lookup = new Promise<{ amount: number }>((resolve) => { release = resolve })
  let role = "manager"
  let live = true
  let metadata: Record<string, unknown> | null = null
  const base = fakeScope({ user_1: "manager" })
  const scope = { resolve: (key: string) => {
    if (key === "user") return { listUsers: async () => live ? [{ id: "user_1", metadata }] : [] }
    if (key === "staff") return { pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async () => [{ role }], listStaffApiKeyRoles: async () => [{ role }], createStaffAuditEntries: async (row: Entry) => { base.entries.push(row); return { id: "audit_denied" } } }
    if (key === "payment") return { retrievePayment: async () => { started(); return lookup } }
    return base.scope.resolve(key)
  } }
  const res = Object.assign(new EventEmitter(), { locals: {}, statusCode: 200, end: () => undefined, json: (body: unknown) => body })
  const next = jest.fn()
  const request = staffGate({ method: "POST", url: `/admin/payments/pay_wait/${action}`, body: {}, scope, headers: {}, socket: {}, auth_context: { actor_id: "user_1", actor_type: change.startsWith("key-") ? "api-key" : "user" } } as never, res as never, next)
  await lookupStarted
  if (change === "demotion") role = "support"
  if (change.startsWith("key-")) role = change.slice(4)
  if (change === "deletion") live = false
  if (change === "deactivation") metadata = { status: "DEACTIVATED" }
  release({ amount: 750 })
  await request
  expect(next).toHaveBeenCalledWith(expect.objectContaining({ type: (change === "demotion" || change.startsWith("key-")) ? "forbidden" : "unauthorized" }))
  expect(next).not.toHaveBeenCalledWith()
})

it("rechecks the integration route allow-list after a role change even when the permission overlaps", async () => {
  const base = fakeScope({})
  let reads = 0
  const scope = { resolve: (key: string) => key === "staff" ? {
    listStaffApiKeyRoles: async () => [{ role: ++reads === 1 ? "manager" : "integration" }],
  } : base.scope.resolve(key) }
  const res = Object.assign(new EventEmitter(), { locals: {}, statusCode: 200, end: () => undefined })
  const next = jest.fn()
  await staffGate({ method: "POST", url: "/admin/reports/sales", body: {}, scope, headers: {}, socket: {}, auth_context: { actor_id: "key_caller", actor_type: "api-key" } } as never, res as never, next)
  expect(next).toHaveBeenCalledWith(expect.objectContaining({ type: "forbidden" }))
  expect(next).not.toHaveBeenCalledWith()
})

describe("growth role through the real staff gate", () => {
  it("admits a consented campaign send and audits its completion", async () => {
    const r = await run({ method: "POST", url: "/admin/email/campaigns/send", roles: { user_1: "growth" }, body: { campaign: { name: "Example news" } } })
    expect(r.passed).toBe(true)
    r.res.emit("finish")
    await flush()
    expect(r.entries).toEqual([expect.objectContaining({ action: "email.campaign_sent", actor_role: "growth", outcome: "ok" })])
    expect(JSON.stringify(r.entries)).not.toContain("Example news")
  })

  it.each(["/admin/deals-fees/settings", "/admin/loyalty/settings", "/admin/payments/pay_test/refund", "/admin/email/settings", "/admin/email/log/noti_test/retry"])("refuses growth mutation at %s", async (url) => {
    const r = await run({ method: "POST", url, roles: { user_1: "growth" } })
    expect(r.passed).toBe(false)
    expect(r.errors).toHaveLength(1)
  })
})


describe("manual crypto full-capture audit", () => {
  it.each([undefined, { amount: 1, amount_received: 1, amount_cents: 1 }])("audits the server's $750 and alerts regardless of body %j", async (body) => {
    jest.mocked(alertLargeMoney).mockClear()
    const r = await run({ method: "POST", url: "/admin/crypto/payments/pay_verified/capture?fields=id", roles: { user_1: "manager" }, body })
    expect(r.passed).toBe(true)
    r.res.emit("finish")
    await flush()
    expect(r.entries).toEqual([expect.objectContaining({ action: "crypto.capture_now", amount: 750, outcome: "ok" })])
    expect(alertLargeMoney).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "crypto.capture_now", amount: 750 }))
  })
})


it("records a failed crypto capture amount lookup and sends no money alert", async () => {
  jest.mocked(alertLargeMoney).mockClear()
  const r = await run({ method: "POST", url: "/admin/crypto/payments/pay_missing/capture", roles: { user_1: "manager" }, paymentError: new Error("missing payment") })
  expect(r.passed).toBe(false)
  expect(r.errors).toHaveLength(1)
  r.res.statusCode = 500
  r.res.emit("finish")
  await flush()
  expect(r.entries).toEqual([expect.objectContaining({ action: "crypto.capture_now", amount: null, outcome: "failed" })])
  expect(alertLargeMoney).not.toHaveBeenCalled()
})

it.each(["/admin/staff/orders/stages", "/admin/staff/order-stages"])("keeps fulfilment access and the parked desk denial at %s", async (url) => {
  expect((await run({ method: "GET", url, roles: { user_1: "fulfilment" } })).passed).toBe(true)
  expect((await run({ method: "GET", url, roles: { user_1: "desk" } })).passed).toBe(false)
})

// Core capture must never race Cash App cancellation outside its payment lock.
it.each(["owner", "manager"])("refuses core Cash App capture for %s before dispatch", async (role) => {
  const result = await run({ method: "POST", url: "/admin/payments/pay_cashapp/capture", roles: { user_1: role }, providerId: "pp_cashapp_default" })
  expect(result.passed).toBe(false)
  expect((result.errors[0] as Error).message).toMatch(/Cash App payments.*Mark paid/)
})

it("keeps core capture available for other providers", async () => {
  const result = await run({ method: "POST", url: "/admin/payments/pay_card/capture", roles: { user_1: "owner" }, providerId: "pp_octopay_native" })
  expect(result.errors).toEqual([])
  expect(result.passed).toBe(true)
})

it("refuses core Cash App capture with a privileged secret API key", async () => {
  const result = await run({ method: "POST", url: "/admin/payments/pay_cashapp/capture", actorType: "api-key", keyRole: "owner", providerId: "pp_cashapp_default" })
  expect(result.passed).toBe(false)
  expect((result.errors[0] as Error).message).toMatch(/Cash App payments.*Mark paid/)
})

// Collection "Mark as paid" would capture Cash App without the amount check or a reserved transaction id.
it.each(["owner", "manager", "legacy_full", "accountant", "fulfilment", "support"])("refuses collection Mark as paid with the Cash App provider for %s", async (role) => {
  const result = await run({ method: "POST", url: "/admin/payment-collections/paycol_1/mark-as-paid", roles: { user_1: role }, body: { order_id: "order_1", provider_id: "pp_cashapp_default" } })
  expect(result.passed).toBe(false)
  expect(result.errors.length).toBeGreaterThan(0)
  if (role === "owner" || role === "manager" || role === "legacy_full") {
    expect((result.errors[0] as Error).message).toMatch(/Cash App payments.*Mark paid/)
  }
})

it.each([undefined, "owner"])("refuses collection Mark as paid with the Cash App provider for a secret API key (role %s)", async (keyRole) => {
  const result = await run({ method: "POST", url: "/admin/payment-collections/paycol_1/mark-as-paid", actorType: "api-key", keyRole, body: { order_id: "order_1", provider_id: "pp_cashapp_default" } })
  expect(result.passed).toBe(false)
  expect((result.errors[0] as Error).message).toMatch(/Cash App payments.*Mark paid/)
})

// With no provider_id Medusa marks the collection paid through pp_system_default, which always authorizes:
// no money check at all. Same rule as the test provider: only a local box with the explicit flag.
describe("collection Mark as paid with the system provider", () => {
  const saved = { flag: process.env.ALLOW_TEST_PAYMENT_PROVIDER, env: process.env.NODE_ENV }
  const setEnv = (flag: string | undefined, env: string) => {
    if (flag === undefined) delete process.env.ALLOW_TEST_PAYMENT_PROVIDER
    else process.env.ALLOW_TEST_PAYMENT_PROVIDER = flag
    ;(process.env as Record<string, string>).NODE_ENV = env
  }
  afterEach(() => setEnv(saved.flag, saved.env ?? "test"))
  const bodies = [{ order_id: "order_1" }, { order_id: "order_1", provider_id: "pp_system_default" }]

  it.each(bodies)("refuses %j for an owner when the test provider is not allowed", async (body) => {
    setEnv(undefined, "development")
    const result = await run({ method: "POST", url: "/admin/payment-collections/paycol_1/mark-as-paid", roles: { user_1: "owner" }, body })
    expect(result.passed).toBe(false)
    expect((result.errors[0] as Error).message).toMatch(/no payment was checked/)
  })

  it.each(bodies)("refuses %j in production even with the flag", async (body) => {
    setEnv("true", "production")
    const result = await run({ method: "POST", url: "/admin/payment-collections/paycol_1/mark-as-paid", actorType: "api-key", keyRole: undefined, body })
    expect(result.passed).toBe(false)
    expect((result.errors[0] as Error).message).toMatch(/no payment was checked/)
  })

  it.each(bodies)("allows %j locally with ALLOW_TEST_PAYMENT_PROVIDER=true", async (body) => {
    setEnv("true", "development")
    const result = await run({ method: "POST", url: "/admin/payment-collections/paycol_1/mark-as-paid", roles: { user_1: "owner" }, body })
    expect(result.errors).toEqual([])
    expect(result.passed).toBe(true)
  })

  it("keeps the Cash App refusal when the test provider is allowed", async () => {
    setEnv("true", "development")
    const result = await run({ method: "POST", url: "/admin/payment-collections/paycol_1/mark-as-paid", roles: { user_1: "owner" }, body: { order_id: "order_1", provider_id: "pp_cashapp_default" } })
    expect((result.errors[0] as Error).message).toMatch(/Cash App payments.*Mark paid/)
  })
})
