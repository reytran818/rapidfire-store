import { EventEmitter } from "node:events"
import { annotateAudit, staffGate } from "../gate"
import { forgetRole } from "../role-lookup"
import { alertRoleChange, alertLargeMoney } from "../alerts"
import { composedAccessSnapshot } from "./access-snapshot-fixture"

jest.mock("../alerts", () => ({
  alertRoleChange: jest.fn(), alertLargeMoney: jest.fn(), alertSettings: () => ({ moneyThreshold: 500 }),
  isLargeMoneyAction: (amount: number | null, threshold: number) => amount !== null && amount >= threshold,
  maybeAlertLoginFailures: jest.fn(), LOGIN_FAILED_ACTION: "auth.login_failed",
}))

function setup(path: string, retrievePayment = jest.fn(async () => ({ amount: 750 }))) {
  forgetRole()
  const entries: Array<Record<string, unknown>> = []
  const logError = jest.fn()
  const scope = { resolve: (key: string) => {
    if (key === "user") return { listUsers: async () => [{ id: "user_test" }] }
    if (key === "staff") return { pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => scope.resolve(k))(id), listStaffRoleAssignments: async () => [{ user_id: "user_test", role: "owner" }], createStaffAuditEntries: async (row: unknown) => { entries.push(row as Record<string, unknown>); return { id: "audit_test" } } }
    if (key === "payment") return { retrievePayment }
    return { error: logError }
  } }
  const res = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: false, end: () => undefined, locals: {}, json: (body: unknown) => body })
  const req = { method: "POST", originalUrl: path, url: path, body: {}, scope, headers: {}, socket: {}, auth_context: { actor_id: "user_test", actor_type: "user" } }
  return { req, res, entries, logError }
}
const flush = () => new Promise((r) => setTimeout(r, 50))
beforeEach(() => jest.clearAllMocks())

it.each(["capture", "refund"])("records a failed %s when the payment amount lookup rejects", async (action) => {
  const retrievePayment = jest.fn(async () => { throw new Error("Payment not found") })
  const { req, res, entries, logError } = setup(`/admin/payments/pay_test/${action}`, retrievePayment)
  await staffGate(req as never, res as never, (() => undefined) as never)
  res.statusCode = 404
  res.json({ message: "Payment not found" })
  res.writableFinished = true
  res.emit("finish")
  res.emit("close")
  await flush()
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({
    action: action === "capture" ? "payments.captured" : "payments.refunded",
    outcome: "failed",
    status_code: 404,
    amount: null,
    target_type: "payment",
    target_id: "pay_test",
  })
  expect(logError).toHaveBeenCalledWith(expect.stringContaining("payment amount lookup"))
  expect(alertLargeMoney).not.toHaveBeenCalled()
})

it.each(["capture", "refund"])("keeps the committed %s audit and alert when a later lookup rejects", async (action) => {
  let committed = false
  const retrievePayment = jest.fn(async () => {
    if (committed) throw new Error("Payment lookup unavailable")
    return { amount: 750 }
  })
  const { req, res, entries } = setup(`/admin/payments/pay_test/${action}`, retrievePayment)
  await staffGate(req as never, res as never, (() => undefined) as never)
  committed = true
  res.json({ payment: { id: "pay_test" } })
  res.writableFinished = true
  res.emit("finish")
  await flush()
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({ outcome: "ok", amount: 750 })
  expect(alertLargeMoney).toHaveBeenCalledWith(req.scope, expect.objectContaining({ amount: 750, entryId: "audit_test" }))
})

it("records the late committed role grant and emits its alert after disconnect", async () => {
  const { req, res, entries } = setup("/admin/staff/roles/user_target")
  await staffGate(req as never, res as never, (() => undefined) as never)
  res.emit("close")
  await flush()
  expect(entries).toHaveLength(0)
  annotateAudit(res as never, { roleChange: { targetUserId: "user_target", from: null, to: "owner" }, changes: { before: { role: null }, after: { role: "owner" } } })
  res.json({ changed: true })
  res.end()
  await flush()
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({ outcome: "aborted", changes: { before: { role: null }, after: { role: "owner" } } })
  expect(alertRoleChange).toHaveBeenCalledWith(req.scope, expect.objectContaining({ targetUserId: "user_target", to: "owner" }))
})

it("reads the full payment amount from the service even when response fields omit it", async () => {
  const { req, res, entries } = setup("/admin/payments/pay_test/capture")
  await staffGate(req as never, res as never, (() => undefined) as never)
  res.json({ payment: { id: "pay_test" } })
  res.writableFinished = true
  res.emit("finish")
  await flush()
  expect(entries[0]).toMatchObject({ amount: 750 })
  expect(alertLargeMoney).toHaveBeenCalledWith(req.scope, expect.objectContaining({ amount: 750 }))
})
