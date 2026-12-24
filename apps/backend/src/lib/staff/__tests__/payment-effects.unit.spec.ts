import { EventEmitter } from "node:events"
import { staffGate } from "../gate"
import PaymentModuleService from "@medusajs/payment/dist/services/payment-module"
import { MikroOrmBase } from "@medusajs/framework/utils"
import { guardStaffTransactions, withStaffAuthorization } from "../../../modules/staff/authorization"

class Repository extends MikroOrmBase {
  constructor(manager: unknown) { super({ manager }) }
}

function fixture(operation: "capture" | "refund", actorType = "user") {
  let caller: { role: string; metadata: Record<string, unknown> | null } | undefined = { role: "manager", metadata: null }
  let resume!: () => void
  let committed!: () => void
  const pause = new Promise<void>((resolve) => { resume = resolve })
  const waiting = new Promise<void>((resolve) => { committed = resolve })
  let transactions = 0
  let locked = false
  const execute = jest.fn(async (sql: string) => {
    if (sql.startsWith("update")) { locked = true; return [] }
    if (actorType === "api-key") {
      return caller ? [{ ...caller, type: "secret", revoked_at: null }] : []
    }
    return caller ? [caller] : []
  })
  const query = () => ({ where: () => ({ forUpdate: () => ({ select: async () => [] }) }) })
  query.raw = async () => []
  const manager = { execute, getTransactionContext: () => query, transactional: async (action: (manager: unknown) => Promise<unknown>) => {
    const result = await action(manager)
    locked = false
    if (++transactions === 1) { committed(); await pause }
    return result
  } }
  const repository = new Repository(manager)
  Object.assign(repository, { serialize: async (value: unknown) => value })
  const payment = { id: "pay_test", provider_id: "local", payment_collection_id: "pc_test", amount: 10, raw_amount: { value: "10", precision: 20 }, currency_code: "usd", data: {}, captures: operation === "refund" ? [{ raw_amount: { value: "10", precision: 20 } }] : [], refunds: [] }
  const write = jest.fn(async () => ({ id: "effect_test", raw_amount: { value: "10", precision: 20 } }))
  const provider = jest.fn(async () => ({ data: { accepted: true } }))
  const update = jest.fn(async () => repository.transaction(async () => payment))
  const remove = jest.fn(async () => [])
  const service = new (PaymentModuleService as unknown as new (container: object, options: object) => PaymentModuleService)({
    baseRepository: repository,
    paymentService: { retrieve: async () => payment, update },
    captureService: { create: write, delete: remove }, refundService: { create: write, delete: remove },
    paymentProviderService: { capturePayment: provider, refundPayment: provider },
  }, {})
  Object.assign(service, { maybeUpdatePaymentCollection_: async () => repository.transaction(async () => "settled"), retrievePayment: async () => payment })
  guardStaffTransactions()
  const scope = { resolve: (key: string) => {
    if (key === "staff") return { listStaffApiKeyRoles: async () => caller ? [{ role: caller.role }] : [], createStaffAuditEntries: async () => ({ id: "audit_test" }) }
    if (key === "payment") return service
    throw new Error(`Unexpected service ${key}`)
  } }
  return { scope, service, repository, provider, update, remove, waiting, resume: () => resume(), locked: () => locked, revoke: (change: string) => {
    if (change === "demotion") caller!.role = "support"
    if (change === "integration") caller!.role = "integration"
    if (change === "unknown") caller!.role = "unknown"
    if (change === "deletion") caller = undefined
    if (change === "deactivation") caller!.metadata = { status: "DEACTIVATED" }
  } }
}

it.each(["capture", "refund"].flatMap((operation) => ["demotion", "deletion", "deactivation"].map((change) => [operation, change])))
("native %s refuses %s after its database commit and before provider dispatch", async (operation, change) => {
  const f = fixture(operation as "capture" | "refund")
  const result = withStaffAuthorization({ actorId: "caller", permissions: [operation === "capture" ? "payments.capture" : "payments.refund"] }, () => operation === "capture" ? f.service.capturePayment({ payment_id: "pay_test" }) : f.service.refundPayment({ payment_id: "pay_test" }))
  await f.waiting
  f.revoke(change)
  f.resume()
  await expect(result).rejects.toThrow(/Staff access/)
  expect(f.provider).not.toHaveBeenCalled()
  expect(f.remove).toHaveBeenCalledTimes(1)
})

it.each(["capture", "refund"])("native %s owns authorization through dispatch and finishes accepted-effect bookkeeping", async (operation) => {
  const f = fixture(operation as "capture" | "refund")
  f.provider.mockImplementation(async () => {
    expect(f.locked()).toBe(true)
    // Simulate a revocation immediately after dispatch; completion must retain the accepted effect.
    f.revoke("deactivation")
    return { data: { accepted: true } }
  })
  const result = withStaffAuthorization({ actorId: "caller", permissions: [operation === "capture" ? "payments.capture" : "payments.refund"] }, () => operation === "capture" ? f.service.capturePayment({ payment_id: "pay_test" }) : f.service.refundPayment({ payment_id: "pay_test" }))
  await f.waiting
  f.resume()
  await expect(result).resolves.toMatchObject({ id: "pay_test" })
  expect(f.provider).toHaveBeenCalledTimes(1)
  expect(f.update).toHaveBeenCalledTimes(1)
  expect(f.remove).not.toHaveBeenCalled()
})

it("accepted payment bookkeeping does not exempt another module's writes", async () => {
  const f = fixture("capture")
  const foreign = new Repository({ transactional: async (action: (manager: unknown) => Promise<unknown>) => action({
    execute: async (sql: string) => sql.startsWith("update") ? [] : [{ role: "support", metadata: { status: "DEACTIVATED" } }],
  }) })
  const write = jest.fn(async () => "foreign mutation")
  Object.assign(f.service, { maybeUpdatePaymentCollection_: async () => {
    await expect(foreign.transaction(write)).rejects.toThrow(/Staff access/)
  } })
  const result = withStaffAuthorization({ actorId: "caller", permissions: ["payments.capture"] }, () => f.service.capturePayment({ payment_id: "pay_test" }))
  await f.waiting
  f.resume()
  await expect(result).resolves.toMatchObject({ id: "pay_test" })
  expect(write).not.toHaveBeenCalled()
})


it.each(["capture", "refund"])("keeps accepted %s bookkeeping when the ownership transaction commit fails", async (operation) => {
  const f = fixture(operation as "capture" | "refund")
  const transaction = f.repository.transaction
  let invocation = 0
  f.repository.transaction = async function (task, options) {
    const current = ++invocation
    const result = await transaction.call(this, task, options)
    // The second invocation owns provider dispatch, after the provisional record committed.
    if (current === 2) throw new Error("Ownership connection lost after accepted bookkeeping")
    return result
  }
  const result = withStaffAuthorization({ actorId: "caller", permissions: [operation === "capture" ? "payments.capture" : "payments.refund"] }, () => operation === "capture" ? f.service.capturePayment({ payment_id: "pay_test" }) : f.service.refundPayment({ payment_id: "pay_test" }))
  await f.waiting
  f.resume()
  await expect(result).resolves.toMatchObject({ id: "pay_test" })
  expect(f.provider).toHaveBeenCalledTimes(1)
  expect(f.update).toHaveBeenCalledTimes(1)
  expect(f.remove).not.toHaveBeenCalled()
})

it.each(["capture", "refund"].flatMap((operation) => ["demotion", "integration", "unknown"].map((change) => [operation, change])))
("native API-key %s refuses %s during the handler wait before provider dispatch", async (operation, change) => {
  const f = fixture(operation as "capture" | "refund", "api-key")
  const res = Object.assign(new EventEmitter(), { locals: {}, statusCode: 200, end: () => undefined, json: (body: unknown) => body })
  let result!: Promise<unknown>
  await staffGate({ method: "POST", url: `/admin/payments/pay_test/${operation}`, body: {}, scope: f.scope, headers: {}, socket: {}, auth_context: { actor_id: "key_caller", actor_type: "api-key" } } as never, res as never, (error?: unknown) => {
    if (error) throw error
    result = operation === "capture" ? f.service.capturePayment({ payment_id: "pay_test" }) : f.service.refundPayment({ payment_id: "pay_test" })
  })
  await f.waiting
  f.revoke(change)
  f.resume()
  await expect(result).rejects.toThrow(/Staff access/)
  expect(f.provider).not.toHaveBeenCalled()
  expect(f.remove).toHaveBeenCalledTimes(1)
})
