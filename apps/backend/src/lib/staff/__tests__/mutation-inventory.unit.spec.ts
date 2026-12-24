import ts from "typescript"
import PaymentModuleService from "@medusajs/payment/dist/services/payment-module"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { EventEmitter } from "node:events"
import { createMedusaContainer, ContainerRegistrationKeys, Modules, MikroOrmBase } from "@medusajs/framework/utils"
import { guardStaffTransactions, withStaffAuthorization, withStaffSystemEffect } from "../../../modules/staff/authorization"
import { staffGate } from "../gate"
import { forgetRole } from "../role-lookup"
import { matchRoute, requiredPermissions } from "../route-policy"
import { allowListCanRequest, isAllowListRole } from "../integration"
import { ROLES, roleCan } from "../roles"

import { POST as addNote } from "../../../api/admin/staff/notes/route"
import { composedAccessSnapshot } from "./access-snapshot-fixture"

// HTTP discovery normally follows module boot. Replace only unrelated global startup registration.
jest.mock("../../data-requests/writer-guard", () => ({
  ...jest.requireActual("../../data-requests/writer-guard"),
  installErasureWriteGuards: jest.fn(),
}))

class TestRepository extends MikroOrmBase {
  constructor(manager: unknown) { super({ manager }) }
}

const root = join(__dirname, "../../../../../..")
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })
}

// Derive entrypoints from the installed router and repository source, rather than operation labels.
const routeRoots = [
  join(root, "apps/backend/src/api/admin"),
  join(root, "node_modules/@medusajs/medusa/dist/api/admin"),
  join(root, "node_modules/@octopay/medusa/.medusa/server/src/api/admin"),
]
const entrypoints = routeRoots.flatMap((dir) => files(dir).filter((file) => /\/route\.(ts|js)$/.test(file)).flatMap((file) => {
  const methods = Object.keys(require(file)).filter((method) => /^(POST|PUT|PATCH|DELETE)$/.test(method))
  const path = "/admin/" + relative(dir, file).split("/").slice(0, -1).map((part) => part.startsWith("[") ? "target" : part).join("/")
  return [...new Set(methods)].flatMap((method) => {
    const policy = matchRoute(method, path).policy
    const bodies = [{}, ...Object.keys(policy?.actionRequires ?? {}).map((action) => ({ action })),
      ...Object.keys(policy?.bodyKeyRequires ?? {}).map((key) => ({ [key]: [] }))]
    return bodies.map((body) => ({ file, method, path, body }))
  })
}))

const repositoryFiles = files(join(root, "node_modules/@medusajs")).filter((file) => /\/dist\/repositories\/[^/]+\.js$/.test(file))
const repositories = repositoryFiles.flatMap((file) => {
  const exported = require(file) as Record<string, unknown>
  return Object.values(exported).filter((value): value is typeof MikroOrmBase => typeof value === "function" && value.prototype instanceof MikroOrmBase)
})

guardStaffTransactions()

it("finds actual money, stock, customer and bulk entrypoints and native repositories", () => {
  expect(entrypoints.length).toBeGreaterThan(200)
  for (const path of ["/admin/cashapp/payments/target/capture", "/admin/staff/orders/bulk", "/admin/customers/target"]) {
    expect(entrypoints.some((entry) => entry.path === path)).toBe(true)
  }
  expect(repositories.length).toBeGreaterThan(5)
  for (const repository of repositories) expect(repository.prototype.transaction).toBe(MikroOrmBase.prototype.transaction)
})

it("binds every discovered mutation entrypoint to its exported handler and actual callees", () => {
  const handlers = new Map<string, Function>()
  for (const entry of entrypoints) {
    const key = `${entry.file}:${entry.method}`
    if (handlers.has(key)) continue
    const handler = require(entry.file)[entry.method]
    expect(typeof handler).toBe("function")
    handlers.set(key, handler)
    const body = handler.toString()
    const ast = ts.createSourceFile("handler.ts", `const handler = ${body}`, ts.ScriptTarget.Latest, true)
    const calls: string[] = []
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) calls.push(node.expression.getText(ast))
      ts.forEachChild(node, visit)
    }
    visit(ast)
    // An actual callable path to workflows, module service writes or an explicit rejection must exist.
    expect(calls.filter((call) => !/^res\.(?:json|status|send|end)$/.test(call)).length).toBeGreaterThan(0)
    // Direct database dispatch in a route would bypass module ownership. All route writes delegate.
    expect(body).not.toMatch(/\.(?:raw|query|execute)\(\s*["'`]\s*(?:insert|update|delete|truncate)\b/i)
    expect(body).not.toMatch(/withStaffSystemEffect|withStaffAuthorization\(\s*undefined/)
  }
  expect(handlers.size).toBeGreaterThan(200)
})

it("replaces the older registration-only guard when application code reloads", async () => {
  const current = MikroOrmBase.prototype.transaction
  const execute = jest.fn(async (sql: string) => sql.startsWith("update") ? [] : [])
  const legacy: typeof current = async function (task) { return this.getFreshManager().transactional(task) }
  Reflect.set(legacy, Symbol.for("rapidfire.staff.transaction-authorization"), true)
  try {
    MikroOrmBase.prototype.transaction = legacy
    guardStaffTransactions()
    const repository = new TestRepository({ transactional: async (action: (manager: unknown) => Promise<unknown>) => action({ execute }) })
    await expect(withStaffAuthorization({ actorId: "deleted", permissions: ["payments.capture"] }, () => repository.transaction(async () => "bypass"))).rejects.toThrow(/Staff access/)
  } finally {
    MikroOrmBase.prototype.transaction = current
  }
})


function callerFixture() {
  let role = "owner"
  let live = true
  let metadata: Record<string, unknown> | null = null
  let entered!: () => void
  let resume!: () => void
  const waiting = new Promise<void>((resolve) => { entered = resolve })
  const pause = new Promise<void>((resolve) => { resume = resolve })
  const execute = async (sql: string) => sql.startsWith("update") ? [] : live ? [{ role, metadata }] : []
  const repository = new TestRepository({ transactional: async (action: (manager: unknown) => Promise<unknown>) => {
    entered()
    await pause
    return action({ execute })
  } })
  const write = jest.fn(async () => ({ id: "record_test", body: "Test note", created_at: new Date() }))
  const scope = createMedusaContainer()
  scope.register({
    [Modules.USER]: { resolve: () => ({ listUsers: async () => live ? [{ id: "caller", metadata }] : [] }) },
    staff: { resolve: () => ({ pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async () => [{ role }], createStaffNotes: () => repository.transaction(write), createStaffAuditEntries: async () => ({ id: "audit_test" }) }) },
    [Modules.CUSTOMER]: { resolve: () => ({ createCustomers: () => repository.transaction(async () => [await write()]), deleteCustomers: async () => undefined }) },
    [Modules.EVENT_BUS]: { resolve: () => ({ emit: async () => undefined, releaseGroupedEvents: async () => undefined, clearGroupedEvents: async () => undefined }) },
    [ContainerRegistrationKeys.QUERY]: { resolve: () => ({ graph: async () => ({ data: [{ id: "record_test" }] }) }) },
    [ContainerRegistrationKeys.REMOTE_QUERY]: { resolve: () => async () => [{ id: "record_test" }] },
    logger: { resolve: () => ({ error: jest.fn(), warn: jest.fn() }) },
  })
  const res = Object.assign(new EventEmitter(), { locals: {}, statusCode: 200, end: () => undefined, json: () => undefined, status: () => res })
  return { scope, res, write, waiting, resume, revoke: (change: string) => {
    if (change === "demotion") role = "accountant"
    if (change === "deletion") live = false
    if (change === "deactivation") metadata = { status: "DEACTIVATED" }
  } }
}

const createCustomer = require(entrypoints.find((entry) => entry.path === "/admin/customers" && entry.method === "POST" && entry.file.startsWith(routeRoots[1]))!.file).POST as typeof addNote

const callers = [
  { path: "/admin/staff/notes", handler: addNote, body: { target_type: "customer", target_id: "record_test", body: "Test note" } },
  { path: "/admin/customers", handler: createCustomer, body: { email: "sample@example.com" } },
]

async function executeCaller(entry: typeof callers[number], change: string, bypass = false) {
  forgetRole()
  const f = callerFixture()
  const req = { method: "POST", url: entry.path, body: entry.body, validatedBody: entry.body, queryConfig: { fields: ["id"] }, scope: f.scope, headers: {}, socket: {}, auth_context: { actor_id: "caller", actor_type: "user" } }
  let result!: Promise<unknown>
  await staffGate(req as never, f.res as never, (error) => {
    if (error) throw error
    // The negative control replaces this actual route's exported caller with a context-clearing version.
    const handler = bypass ? (...args: Parameters<typeof entry.handler>) => withStaffSystemEffect(() => entry.handler(...args)) : entry.handler
    result = handler(req as never, f.res as never)
  })
  const settled = result.then((value) => ({ value }), (error) => ({ error }))
  await Promise.race([f.waiting, settled.then(() => { throw new Error("Caller never reached its mutation") })])
  f.revoke(change)
  f.resume()
  return { f, outcome: await settled }
}

it.each(callers.flatMap((entry) => ["demotion", "deletion", "deactivation"].map((change) => ({ entry, change }))))
("executes $entry.path through its real handler and workflow/module caller after $change", async ({ entry, change }) => {
  expect(entrypoints.some((discovered) => discovered.path === entry.path)).toBe(true)
  const { f, outcome } = await executeCaller(entry, change)
  expect(outcome).toMatchObject({ error: expect.objectContaining({ message: expect.stringMatching(/Staff access/) }) })
  expect(f.write).not.toHaveBeenCalled()
})

it.each(callers)("negative control detects authorization cleared by the actual $path caller", async (entry) => {
  const { f, outcome } = await executeCaller(entry, "deletion", true)
  const assertDenied = () => {
    expect(outcome).toMatchObject({ error: expect.objectContaining({ message: expect.stringMatching(/Staff access/) }) })
    expect(f.write).not.toHaveBeenCalled()
  }
  expect(assertDenied).toThrow()
  expect(f.write).toHaveBeenCalledTimes(1)
})

it("inventories explicit system exemptions across routes, workflows, jobs, scripts and custom mutations", () => {
  const sourceRoot = join(root, "apps/backend/src")
  const systemExemptions = new Set([
    "modules/staff/authorization.ts", // engine rollback and owned payment dispatch/bookkeeping
    "lib/staff/audit.ts", // append-only attempt reporting
    "lib/staff/role-change.ts", // committed grant delivery/reconciliation
    "lib/staff/gate.ts", // establishes caller authority
    "workflows/shipping-accounts/steps.ts", // link-module calls inside the repair transaction that already holds the guard
  ])
  for (const file of files(sourceRoot).filter((file) => /\.ts$/.test(file) && !file.includes("/__tests__/"))) {
    const source = readFileSync(file, "utf8")
    if (/\bwithStaff(?:SystemEffect|Authorization)\b/.test(source)) {
      expect(systemExemptions.has(relative(sourceRoot, file))).toBe(true)
    }
  }
  // System jobs and scripts start without a staff identity; the actual module guard must preserve them.
  const repository = new TestRepository({ transactional: async (action: (manager: unknown) => Promise<unknown>) => action({ execute: jest.fn() }) })
  return expect(repository.transaction(async () => "system")).resolves.toBe("system")
})


it("traces every installed native provider caller to ownership or an explicit read exemption", () => {
  const file = require.resolve("@medusajs/payment/dist/services/payment-module")
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const reads = new Set(["listPaymentProviders", "listAndCountPaymentProviders", "listPaymentMethods", "listAndCountPaymentMethods", "getWebhookActionAndData"])
  const traced: string[] = []
  function visit(node: ts.Node) {
    if (ts.isMethodDeclaration(node) && node.body && node.body.getText(source).includes("this.paymentProviderService_.")) {
      const name = node.name.getText(source)
      traced.push(name)
      if (!reads.has(name)) {
        const method = Reflect.get(PaymentModuleService.prototype, name)
        expect(Reflect.get(method, Symbol.for("rapidfire.staff.transaction-authorization-all-modules-v3"))).toBe(true)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  expect(traced).toContain("capturePaymentFromProvider_")
  expect(traced).toContain("refundPaymentFromProvider_")
  expect(traced).toContain("cancelPayment")
})

it("traces custom SQL writes to transactional module methods or explicit system evidence writers", () => {
  const moduleRoot = join(root, "apps/backend/src/modules")
  const systemWriters = new Set([
    "affiliate/service.ts:recordClick", // shopper aggregate, programme off by default
    "staff/service.ts:prepareRoleAlertAttempt", // independent pre-dispatch evidence commit
    "staff/service.ts:markRoleAlertAttempt", // independent provider dispatch/receipt commit
  ])
  for (const file of files(moduleRoot).filter((file) => file.endsWith("/service.ts"))) {
    const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true)
    const constants = new Map<string, string>()
    function constantsIn(node: ts.Node) {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) constants.set(node.name.text, node.initializer.getText(ast))
      ts.forEachChild(node, constantsIn)
    }
    constantsIn(ast)
    function visit(node: ts.Node) {
      if (ts.isMethodDeclaration(node) && node.body) {
        const sql: string[] = []
        function calls(child: ts.Node) {
          if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression) && child.expression.name.text === "execute" && child.arguments[0]) {
            const argument = child.arguments[0]
            sql.push(ts.isIdentifier(argument) ? constants.get(argument.text) ?? argument.text : argument.getText(ast))
          }
          ts.forEachChild(child, calls)
        }
        calls(node.body)
        if (sql.some((text) => /\b(?:insert\s+into|update\s+["a-z_]+\s+set|delete\s+from|truncate)\b/i.test(text))) {
          const identity = `${relative(moduleRoot, file)}:${node.name.getText(ast)}`
          const decorators = ts.getDecorators(node)?.map((decorator) => decorator.getText(ast)) ?? []
          expect(systemWriters.has(identity) || decorators.some((decorator) => decorator.includes("InjectTransactionManager"))).toBe(true)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(ast)
  }
})

// These suites check role and permission admission only. Collection Mark as paid with no provider_id is also refused
// on content unless the local test provider is allowed (gate.unit.spec.ts covers that rule), so allow it here.
const savedTestProvider = process.env.ALLOW_TEST_PAYMENT_PROVIDER
beforeAll(() => { process.env.ALLOW_TEST_PAYMENT_PROVIDER = "true" })
afterAll(() => {
  if (savedTestProvider === undefined) delete process.env.ALLOW_TEST_PAYMENT_PROVIDER
  else process.env.ALLOW_TEST_PAYMENT_PROVIDER = savedTestProvider
})

// Every discovered method/body branch executes middleware for all roles, including integration API keys.
async function assertInventoryAdmission(entry: typeof entrypoints[number], role: string | null, gate = staffGate) {
  forgetRole()
  const match = matchRoute(entry.method, entry.path)
  expect(match.policy).not.toBeNull()
  const permitted = isAllowListRole(role)
    ? allowListCanRequest(role, entry.method, entry.path)
    : !match.policy?.blocked && requiredPermissions(match, entry.body).every((permission) => roleCan(role, permission, "read_only"))
  const audit = jest.fn(async () => ({ id: "audit_inventory" }))
  const scope = { resolve: (key: string) => {
    if (key === "user") return { listUsers: async () => [{ id: "inventory_caller" }] }
    if (key === "staff") return { pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async () => role ? [{ role }] : [], listStaffApiKeyRoles: async () => [{ role }], createStaffAuditEntries: audit }
    if (key === "payment") return { retrievePayment: async () => ({ amount: 1 }) }
    return { warn: jest.fn(), error: jest.fn() }
  } }
  const res = Object.assign(new EventEmitter(), { locals: {}, statusCode: 200, end: () => undefined, json: () => undefined })
  const next = jest.fn()
  await gate({ method: entry.method, url: entry.path, body: entry.body, scope, headers: {}, socket: {},
    auth_context: { actor_id: "inventory_caller", actor_type: role === "integration" ? "api-key" : "user" } } as never, res as never, next)
  if (permitted) expect(next.mock.calls).toEqual([[]])
  else {
    expect(next).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ type: "forbidden" }))
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "access.denied" }))
  }
}

it.each(entrypoints)("executes the role matrix for $method $path $body", async (entry) => {
  for (const role of [...ROLES, null, "unknown"]) await assertInventoryAdmission(entry, role)
})

it("detects an admission bypass for every discovered mutation, including staff mutations", async () => {
  const bypass: typeof staffGate = async (_req, _res, next) => { next() }
  for (const entry of entrypoints) {
    await expect(assertInventoryAdmission(entry, "integration", bypass)).rejects.toThrow()
  }
})

it("keeps staff authorization memory aligned with transaction scope and alert recovery", () => {
  const memory = readFileSync(join(root, "CLAUDE.md"), "utf8").split("## Staff roles, activity log, internal notes and tracking links")[1].split("## ")[0]
  const decision = readFileSync(join(root, "DECISIONS.md"), "utf8").split("### Staff roles are our own gate")[1].split("### ")[0]
  expect(memory).not.toContain("Secret API keys keep their full access")
  expect(memory).not.toMatch(/Older attempts and ambiguous SendGrid attempts remain pending for provider reconciliation/)
  expect(decision).not.toContain("user/auth/staff repository transactions")
  expect(decision).not.toContain("automatic ambiguous retries stop")
  for (const text of [memory, decision]) {
    expect(text).toContain("all Medusa module")
    expect(text).toContain("at-least-once")
    expect(text).toContain("integration")
    expect(text).toContain("provider receipt")
  }
})
