import { composedAccessSnapshot } from "./access-snapshot-fixture"
import { EventEmitter } from "node:events"
import { dirname, join } from "node:path"
import { updateCustomersWorkflow } from "@medusajs/core-flows"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { staffGate } from "../gate"
import { forgetRole } from "../role-lookup"
import { POST as acceptInvite } from "../../../api/admin/invites/accept/route"
import { acceptStaffInvite } from "../account-creation"

jest.mock("../account-creation", () => ({ acceptStaffInvite: jest.fn() }))
jest.mock("@medusajs/core-flows", () => ({
  ...jest.requireActual("@medusajs/core-flows"), updateCustomersWorkflow: jest.fn(),
}))
// No repository transaction is performed by these response/audit fixtures.
jest.mock("../../../modules/staff/authorization", () => ({
  ...jest.requireActual("../../../modules/staff/authorization"), guardStaffTransactions: jest.fn(),
}))

jest.setTimeout(30_000)

function setup(path: string, identityOnly = false) {
  forgetRole()
  const entries: Record<string, unknown>[] = []
  const service = {
    listUsers: async () => [{ id: "user_catalog" }],
    pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot(() => service)(id), listStaffRoleAssignments: async () => [{ role: "catalog" }],
    createStaffAuditEntries: async (row: Record<string, unknown>) => { entries.push(row); return { id: "audit_test" } },
  }
  const req = {
    method: "POST", originalUrl: path, body: { content: "private CSV", file_name: "private.csv", token: "private-token" },
    validatedBody: {}, filterableFields: { token: "private-token" }, headers: {}, socket: {},
    scope: { resolve: () => service },
    auth_context: identityOnly ? { actor_type: "user", auth_identity_id: "auth_invited" } : { actor_type: "user", actor_id: "user_catalog" },
  }
  const res = Object.assign(new EventEmitter(), { locals: {}, statusCode: 200, writableFinished: true, end: () => undefined, json: jest.fn(), status(code: number) { this.statusCode = code; return this } })
  return { req, res, entries }
}
const flush = () => new Promise((resolve) => setImmediate(resolve))

it.each(["/admin/invites/accept", "/ADMIN/INVITES/ACCEPT"])("audits actorless invite acceptance at %s with identity and resulting user, without token or body", async (path) => {
  jest.mocked(acceptStaffInvite).mockResolvedValue([{ id: "user_invited" }] as never)
  const { req, res, entries } = setup(`${path}?token=private-token`, true)
  const identity = req.auth_context
  req.auth_context = undefined as never
  const next = jest.fn()
  await staffGate(req as never, res as never, next)
  expect(next).toHaveBeenCalledWith()
  // The wildcard staff gate precedes core's route-specific allowUnregistered authentication.
  req.auth_context = identity
  await acceptInvite(req as never, res as never)
  res.emit("finish")
  await flush()
  expect(entries).toEqual([expect.objectContaining({ actor_id: "auth_invited", actor_role: null, action: "staff.invite_accepted", target_type: "user", target_id: "user_invited", outcome: "ok", changes: null })])
  expect(JSON.stringify(entries)).not.toMatch(/private|content|token|file_name/)
})

it("audits failed actorless invite acceptance once without a resulting user", async () => {
  jest.mocked(acceptStaffInvite).mockRejectedValue(new Error("invalid invite"))
  const { req, res, entries } = setup("/admin/invites/accept?token=private-token", true)
  await staffGate(req as never, res as never, jest.fn())
  await acceptInvite(req as never, res as never)
  res.emit("finish")
  res.emit("close")
  await flush()
  expect(entries).toEqual([expect.objectContaining({ actor_id: "auth_invited", outcome: "failed", status_code: 401, target_id: null, changes: null })])
})

it("does not attribute an unauthenticated invite request to a staff identity", async () => {
  const { req, res, entries } = setup("/admin/invites/accept?token=private-token", true)
  req.auth_context = undefined as never
  await staffGate(req as never, res as never, jest.fn())
  res.status(401)
  res.emit("finish")
  await flush()
  expect(entries).toEqual([])
})

it.each(["/admin/lab-data/import/preview", "/ADMIN/LAB-DATA/IMPORT/PREVIEW"])("audits persisted lab previews at %s without recording uploaded content or filename", async (path) => {
  const { req, res, entries } = setup(path)
  await staffGate(req as never, res as never, jest.fn())
  res.json({ import_id: "labimp_test", counts: { total: 1, ready: 1 }, rows: [{ private: "CSV row" }], file_name: "private.csv" })
  res.emit("finish")
  await flush()
  expect(entries).toEqual([expect.objectContaining({
    actor_id: "user_catalog", outcome: "ok", target_type: "lab_import", target_id: "labimp_test",
    changes: { counts: { total: 1, ready: 1 } },
  })])
  expect(JSON.stringify(entries)).not.toMatch(/private|CSV row/)
})

const customerApi = join(dirname(require.resolve("@medusajs/medusa/package.json")), "dist/api/admin/customers")
const updateCustomer = require(join(customerApi, "[id]/route.js")).POST
const customerValidator = require(join(customerApi, "validators.js")).AdminUpdateCustomer()

async function editCustomer(body: Record<string, unknown>, linked = true, path = "/admin/customers/cus_test", actor = "user") {
  const customer = { id: "cus_test", email: "old@example.com" }
  const listAuthIdentities = jest.fn(async () => linked ? [{
    id: "auth_test", app_metadata: { customer_id: customer.id },
    provider_identities: [{ provider: "emailpass", entity_id: customer.email }],
  }] : [])
  const run = jest.fn(async ({ input }) => { Object.assign(customer, input.update); return { result: [customer] } })
  jest.mocked(updateCustomersWorkflow).mockReturnValue({ run } as never)
  const { req, res } = setup(path)
  const service = {
    listUsers: async () => [{ id: "user_test" }],
    pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot(() => service)(id), listStaffRoleAssignments: async () => [{ role: "manager" }],
    listStaffApiKeyRoles: async () => [{ role: "manager" }],
  }
  Object.assign(req, {
    body, validatedBody: customerValidator.parse(body), params: { id: customer.id }, queryConfig: { fields: ["id", "email"] },
    auth_context: { actor_id: "user_test", actor_type: actor },
    scope: { resolve: (key: string) => key === Modules.AUTH ? { listAuthIdentities }
      : key === ContainerRegistrationKeys.REMOTE_QUERY ? async () => [customer] : service },
  })
  let error: unknown
  await staffGate(req as never, res as never, (async (err?: unknown) => {
    error = err
    if (!error) await updateCustomer(req, res)
  }) as never)
  return { error, run, customer, listAuthIdentities }
}

it.each(["user", "api-key"])("refuses an authorized %s customer email edit that would break the linked login", async (actor) => {
  const result = await editCustomer({ email: "new@example.com" }, true, undefined, actor)
  expect(result.error).toMatchObject({ type: "invalid_data", message: expect.stringMatching(/email.*login identifier/i) })
  expect(result.run).not.toHaveBeenCalled()
  expect(result.customer.email).toBe("old@example.com")
  expect(result.listAuthIdentities).toHaveBeenCalledWith({ app_metadata: { customer_id: "cus_test" } }, expect.objectContaining({ relations: ["provider_identities"] }))
})

it.each([null, "OLD@example.com"])("refuses incompatible linked login email %s", async (email) => {
  const result = await editCustomer({ email })
  expect(result.error).toMatchObject({ type: "invalid_data" })
  expect(result.run).not.toHaveBeenCalled()
})

it.each(["/ADMIN/CUSTOMERS/cus_test/", "/admin/%63ustomers/cus_test", "/admin//customers/cus_test"])("checks the routed customer email edit at %s", async (path) => {
  expect((await editCustomer({ email: "new@example.com" }, true, path)).error).toMatchObject({ type: "invalid_data" })
})

it.each([{ first_name: "Example" }, { email: "old@example.com", company_name: "Example" }])("keeps compatible customer profile updates %s", async (body) => {
  const result = await editCustomer(body)
  expect(result.error).toBeUndefined()
  expect(result.run).toHaveBeenCalledTimes(1)
  expect(result.customer.email).toBe("old@example.com")
})

it("keeps email edits for customers without a linked emailpass login", async () => {
  const result = await editCustomer({ email: "new@example.com" }, false)
  expect(result.error).toBeUndefined()
  expect(result.customer.email).toBe("new@example.com")
})
