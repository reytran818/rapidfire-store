// Exercise the real route and workflow with the installed native flows and synthetic persistence.
jest.mock("@medusajs/medusa/core-flows", () => {
  const core = require("node:path").dirname(require.resolve("@medusajs/core-flows"))
  return Object.assign({}, ...[
    "payment/workflows/refund-payment.js", "locking/steps/acquire-lock.js", "locking/steps/release-lock.js",
    "order/steps/add-order-transaction.js", "order/workflows/payments/create-order-refund-credit-lines.js",
    "common/steps/emit-event.js",
  ].map((file) => jest.requireActual(`${core}/${file}`)))
})
jest.mock("@medusajs/medusa/api/admin/payments/helpers", () => ({
  refetchPayment: async (id: string, scope: any) => scope.resolve("payment").retrievePayment(id),
}))
const mockNativeCancel = jest.fn(async (_req: unknown, res: any) => res.json({ order: { id: "order_1" } }))
jest.mock("@medusajs/medusa/api/admin/orders/[id]/cancel/route", () => ({ POST: (req: unknown, res: unknown) => mockNativeCancel(req, res) }))
import { createMedusaContainer, ContainerRegistrationKeys, MathBN, Modules } from "@medusajs/framework/utils"
import { POST } from "../../../api/admin/payments/[id]/refund/route"
import { POST as CANCEL } from "../../../api/admin/orders/[id]/cancel/route"
import { POST as CLEAR } from "../../../api/admin/payments/[id]/refund/clear-unconfirmed/route"
import { STAFF_MODULE } from "../../../modules/staff"
import { allocatedRefundPaymentWorkflow, assertOrderCancellationSafe } from "../refund-payment"
import { fakeReturns, FakeLoyaltyService } from "../../../lib/loyalty/__tests__/fakes"
import { allocationNote } from "../../../modules/loyalty/lib/refund-allocation"

jest.setTimeout(30_000)
// Medusa's payment update deep-merges JSON (mergeObjectProperties), so the fake must too.
const deepMerge = (a: any, b: any): any => (b && typeof b === "object" && !Array.isArray(b) && a && typeof a === "object" && !Array.isArray(a))
  ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, k in b ? deepMerge(a[k], b[k]) : a[k]])) : b
// Like Medusa: the rounded amount is a number, raw_amount keeps the exact decimal text.
const raw = (amount: number | string) => ({ value: MathBN.convert(amount).toFixed(), precision: 20 })
function world() {
  const payment = { id: "pay_1", provider_id: "pp_cashapp_default", amount: 100, raw_amount: raw(100), currency_code: "usd",
    payment_collection_id: "pc_1", metadata: {} as Record<string, any>, captures: [{ id: "cap_1", amount: 100, raw_amount: raw(100) }], refunds: [] as any[],
    payment_collection: { order: { id: "order_1" } } }
  const transactions: any[] = []
  const creditLines: any[] = []
  const changes: any[] = []
  const actions: any[] = []
  const order = { id: "order_1", status: "pending", total: 100, item_subtotal: 100, currency_code: "usd", summary: { pending_difference: 0 },
    payment_collections: [{ id: "pc_1", captured_amount: 100, refunded_amount: 0, payments: [payment] }], credit_lines: creditLines }
  const loyalty = new FakeLoyaltyService()
  loyalty.settings.program_enabled = false
  const refundPayment = jest.fn(async (input) => {
    const amount = input.amount ?? payment.amount
    const captured = payment.captures.reduce((sum: any, row: any) => MathBN.add(sum, row.raw_amount.value), MathBN.convert(0))
    const refunded = payment.refunds.reduce((sum: any, row: any) => MathBN.add(sum, row.raw_amount.value), MathBN.convert(0))
    if (MathBN.gt(MathBN.add(refunded, amount), captured)) throw new Error("over captured amount")
    payment.refunds.push({ id: `ref_${payment.refunds.length + 1}`, amount: Number(amount), raw_amount: raw(amount), note: input.note, metadata: input.metadata, created_by: input.created_by })
    order.payment_collections[0].refunded_amount += Number(amount)
    return structuredClone(payment)
  })
  const updatePayment = jest.fn(async (input: any) => {
    payment.metadata = deepMerge(payment.metadata, structuredClone(input.metadata))
    return structuredClone(payment)
  })
  const addOrderTransactions = jest.fn(async (rows) => {
    const added = rows.map((row: any) => ({ ...row, id: `trx_${transactions.length + 1}` }))
    transactions.push(...added)
    return added
  })
  const confirmOrderChange = jest.fn(async (rows) => {
    const ids = (Array.isArray(rows) ? rows : [rows]).map((row) => typeof row === "string" ? row : row.id)
    for (const change of changes.filter((row) => ids.includes(row.id))) {
      for (const action of actions.filter((row) => row.order_change_id === change.id)) {
        creditLines.push({ id: `credit_${creditLines.length + 1}`, amount: Number(action.amount), raw_amount: raw(action.amount), reference: action.reference, reference_id: action.reference_id })
      }
      change.status = "confirmed"
    }
    return changes.filter((row) => ids.includes(row.id))
  })
  const matches = (row: any, filters: any) => Object.entries(filters).every(([key, value]) => key === "$or" ? (value as any[]).some((f) => matches(row, f)) : Array.isArray(value) ? value.includes(row[key]) : row[key] === value)
  const scope = createMedusaContainer()
  const register = (key: string, value: any) => scope.register(key, { resolve: () => value } as never)
  register(ContainerRegistrationKeys.LOGGER, { error: () => undefined, warn: () => undefined, info: () => undefined })
  register("loyalty", loyalty)
  register(Modules.PAYMENT, { retrievePayment: async () => structuredClone(payment), refundPayment,
    updatePayment })
  register(Modules.ORDER, {
    ...fakeReturns({ [order.id]: order }),
    retrieveOrder: async () => structuredClone(order),
    listOrderTransactions: async (filters: any) => transactions.filter((row) => matches(row, filters)), addOrderTransactions,
    deleteOrderTransactions: async (ids: string[]) => { for (let i = transactions.length - 1; i >= 0; i--) if (ids.includes(transactions[i].id)) transactions.splice(i, 1) },
    listOrderCreditLines: async (filters: any) => creditLines.filter((row) => matches(row, filters)),
    listOrderChanges: async (filters: any) => changes.filter((row) => matches(row, filters)).map((row) => ({ ...row, actions: actions.filter((a) => a.order_change_id === row.id) })),
    createOrderChange: async (input: any) => { const row = { ...input, id: `change_${changes.length + 1}`, version: 1, status: "pending" }; changes.push(row); return row },
    deleteOrderChanges: async (id: string) => { const index = changes.findIndex((row) => row.id === id); if (index >= 0) changes.splice(index, 1) },
    addOrderAction: async (input: any) => { const rows = Array.isArray(input) ? input : [input]; const added = rows.map((row) => ({ ...row, id: `action_${actions.length + 1}` })); actions.push(...added); return added },
    deleteOrderChangeActions: async (ids: string[]) => { for (let i = actions.length - 1; i >= 0; i--) if (ids.includes(actions[i].id)) actions.splice(i, 1) },
    confirmOrderChange,
  })
  const graph = async ({ entity, filters }: any) => ({ data: entity === "payment" ? [structuredClone(payment)] : entity === "order_change" ? changes.filter((row) => matches(row, filters)).map((row) => ({ ...row, actions: actions.filter((a) => a.order_change_id === row.id) })) : [order] })
  register(ContainerRegistrationKeys.QUERY, { graph })
  register(ContainerRegistrationKeys.REMOTE_QUERY, async ({ entryPoint }: any) => entryPoint === "payment" ? [structuredClone(payment)] : entryPoint === "order_payment_collection" ? [{ order: { id: order.id } }] : [order])
  const locked = new Set<string>()
  const execute = jest.fn(async (key: string, job: () => Promise<unknown>) => {
    while (locked.has(key)) await new Promise((resolve) => setTimeout(resolve, 1))
    locked.add(key)
    try { return await job() } finally { locked.delete(key) }
  })
  register(Modules.LOCKING, {
    execute,
    acquire: async (key: string) => { if (locked.has(key)) throw new Error("locked"); locked.add(key) },
    release: async (keys: string | string[]) => { for (const key of Array.isArray(keys) ? keys : [keys]) locked.delete(key) },
  })
  const notes: any[] = []
  const noteFails = { value: false }
  register(STAFF_MODULE, { createStaffNotes: async (row: any) => { if (noteFails.value) throw new Error("notes down"); notes.push(row); return row } })
  register(Modules.EVENT_BUS, { emit: async () => undefined, releaseGroupedEvents: async () => undefined, clearGroupedEvents: async () => undefined })
  const post = async (key: string | null = "operation_1", body: any = { amount: 10 }) => {
    const req = { scope, params: { id: payment.id }, headers: key ? { "idempotency-key": key } : {}, validatedBody: body, auth_context: { actor_id: "staff_1" }, queryConfig: { fields: ["id"] } }
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
    await POST(req as never, res as never)
    return res
  }
  const clear = async (body: any = { note: "Gateway shows no refund" }) => {
    const req = { scope, params: { id: payment.id }, body, auth_context: { actor_id: "staff_1" } }
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), locals: {} as Record<string, any> }
    await CLEAR(req as never, res as never)
    return res
  }
  return { notes, noteFails, clear, scope, post, payment, order, transactions, creditLines, changes, actions, refundPayment, updatePayment, addOrderTransactions, confirmOrderChange, loyalty, locked, execute }
}

it("records a manually returned $10 only once after the response is lost with rewards off", async () => {
  const w = world()
  await w.post()
  await w.post()
  expect(w.payment.refunds).toHaveLength(1)
  expect(w.refundPayment).toHaveBeenCalledTimes(1)
  expect(w.transactions).toHaveLength(1)
  expect(w.creditLines).toHaveLength(1)
})

it("allows a distinct second $10 operation without rebooking the first refund transaction", async () => {
  const w = world()
  await w.post()
  await w.post("operation_2")
  expect(w.payment.refunds).toHaveLength(2)
  expect(w.transactions).toHaveLength(2)
  expect(w.transactions.map((row) => Number(row.amount))).toEqual([-10, -10])
})

it("requires a caller key before moving money", async () => {
  const w = world()
  await expect(w.post(null)).rejects.toThrow(/idempotency/i)
  expect(w.refundPayment).not.toHaveBeenCalled()
})

it.each([{ amount: 11 }, { amount: 10, note: "changed" }, { amount: 10, refund_reason_id: "reason_2" }])("refuses reuse for changed refund contents %j", async (body) => {
  const w = world()
  await w.post()
  await expect(w.post("operation_1", body)).rejects.toMatchObject({ message: expect.stringMatching(/different|match|reus/i) })
  expect(w.refundPayment).toHaveBeenCalledTimes(1)
})

it("repairs a failed order transaction write after the irreversible refund", async () => {
  const w = world()
  w.addOrderTransactions.mockRejectedValueOnce(new Error("transaction unavailable"))
  await expect(w.post()).rejects.toMatchObject({ message: "transaction unavailable" })
  await w.post()
  await w.post()
  expect(w.refundPayment).toHaveBeenCalledTimes(1)
  expect(w.transactions).toHaveLength(1)
  expect(w.creditLines).toHaveLength(1)
})

it("replays an allocated shipping refund before validating its now exhausted allocation budget", async () => {
  const w = world()
  Object.assign(w.order, { item_subtotal: 90, shipping_total: 10 })
  const body = { amount: 10, note: allocationNote({ items_cents: 0, shipping_cents: 1000, tax_cents: 0, return_links: [] }) }
  await w.post("operation_1", body)
  await w.post("operation_1", body)
  expect(w.refundPayment).toHaveBeenCalledTimes(1)
  expect(w.payment.refunds[0].metadata.rewards_allocation.shipping_cents).toBe(1000)
})

it("also requires a persistent key from direct workflow callers", async () => {
  const w = world()
  const outcome = await allocatedRefundPaymentWorkflow(w.scope).run({ input: { payment_id: "pay_1", order_id: "order_1", amount: 10 }, throwOnError: false })
  expect(outcome.errors[0]?.error.message).toMatch(/idempotency/i)
  expect(w.refundPayment).not.toHaveBeenCalled()
})


it("serializes overlapping retries under the order lock", async () => {
  const w = world()
  await Promise.all([w.post(), w.post()])
  expect(w.payment.refunds).toHaveLength(1)
  expect(w.transactions).toHaveLength(1)
  expect(w.creditLines).toHaveLength(1)
})

it.each(["operation_1", "operation_2"])("refuses retry %s after a provider call with an unknown outcome", async (key) => {
  const w = world()
  w.refundPayment.mockRejectedValueOnce(new Error("provider connection lost"))
  await expect(w.post()).rejects.toMatchObject({ message: "provider connection lost" })
  await expect(w.post(key)).rejects.toMatchObject({ message: expect.stringContaining("uncertain outcome") })
  expect(w.refundPayment).toHaveBeenCalledTimes(1)
})

it("replays a full refund without failing the exhausted capture guard", async () => {
  const w = world()
  await w.post("operation_1", { amount: 100 })
  await w.post("operation_1", { amount: 100 })
  expect(w.payment.refunds).toHaveLength(1)
  expect(w.creditLines).toHaveLength(1)
})

it("retains irreversible bookkeeping after a credit-line failure and repairs it once", async () => {
  const w = world()
  w.confirmOrderChange.mockRejectedValueOnce(new Error("order confirmation unavailable"))
  await expect(w.post()).rejects.toMatchObject({ message: "order confirmation unavailable" })
  expect(w.transactions).toHaveLength(1)
  await w.post()
  await w.post()
  expect(w.refundPayment).toHaveBeenCalledTimes(1)
  expect(w.transactions).toHaveLength(1)
  expect(w.creditLines).toHaveLength(1)
})

it("completes a native credit change left pending by an interrupted worker", async () => {
  const w = world()
  await w.post()
  w.creditLines.length = 0
  w.changes[0].status = "pending"
  await w.post()
  expect(w.refundPayment).toHaveBeenCalledTimes(1)
  expect(w.changes).toHaveLength(1)
  expect(w.creditLines).toHaveLength(1)
})

it("keeps the original pending-difference credit amount on repair", async () => {
  const w = world()
  w.order.summary.pending_difference = -4
  w.addOrderTransactions.mockRejectedValueOnce(new Error("order unavailable"))
  await expect(w.post()).rejects.toMatchObject({ message: "order unavailable" })
  w.order.summary.pending_difference = 0
  await w.post()
  expect(w.creditLines[0].amount).toBe(6)
  expect(w.transactions[0].amount).toBe(-10)
})

it("identifies a definitive validation refusal so the form can correct an unsent refund", async () => {
  const w = world()
  await expect(w.post("operation_1", { amount: 101 })).rejects.toMatchObject({ code: "refund_not_started" })
  expect(w.refundPayment).not.toHaveBeenCalled()
  expect(w.payment.metadata.staff_refund_operations).toBeUndefined()
  await w.post("operation_1", { amount: 10 })
  expect(w.payment.refunds).toHaveLength(1)
})


it("refuses to acknowledge a row committed before the provider returns when its lock lease expires", async () => {
  const w = world()
  let releaseProvider!: () => void
  let rowCreated!: () => void
  const provider = new Promise<void>((resolve) => { releaseProvider = resolve })
  const committed = new Promise<void>((resolve) => { rowCreated = resolve })
  const native = w.refundPayment.getMockImplementation()!
  w.refundPayment.mockImplementationOnce(async (input) => {
    const result = await native(input)
    rowCreated()
    await provider
    return result
  })
  const first = w.post()
  try {
    await committed
    w.locked.clear()
    await expect(w.post()).rejects.toMatchObject({ message: expect.stringContaining("uncertain outcome") })
    expect(w.transactions).toHaveLength(0)
  } finally {
    releaseProvider()
    await first
  }
  await w.post()
  expect(w.refundPayment).toHaveBeenCalledTimes(1)
  expect(w.transactions).toHaveLength(1)
})

it("retains an uncertain outcome if the provider returned but its acknowledgement write failed", async () => {
  const w = world()
  const update = w.updatePayment.getMockImplementation()!
  w.updatePayment.mockImplementationOnce(update).mockRejectedValueOnce(new Error("acknowledgement unavailable"))
  await expect(w.post()).rejects.toMatchObject({ message: "acknowledgement unavailable" })
  await expect(w.post()).rejects.toMatchObject({ message: expect.stringContaining("uncertain outcome") })
  expect(w.refundPayment).toHaveBeenCalledTimes(1)
  expect(w.transactions).toHaveLength(0)
})


it("holds the native renewable order lock through provider work and bookkeeping", async () => {
  const w = world()
  await w.post()
  expect(w.execute).toHaveBeenCalledWith("order_1", expect.any(Function), { timeout: 10, expire: 120 })
})


describe("clearing an unconfirmed refund", () => {
  const failOnce = (w: ReturnType<typeof world>) => w.refundPayment.mockRejectedValueOnce(new Error("gateway declined"))

  it("lets a new refund proceed after a failed provider call, only once the intent is cleared", async () => {
    const w = world()
    failOnce(w)
    await expect(w.post()).rejects.toMatchObject({ message: expect.stringContaining("gateway declined") })
    await expect(w.post()).rejects.toMatchObject({ message: expect.stringMatching(/uncertain outcome/) })
    await expect(w.post("operation_2")).rejects.toMatchObject({ message: expect.stringMatching(/uncertain outcome/) })
    const res = await w.clear()
    expect(res.json).toHaveBeenCalledWith({ cleared: 1, adopted: 0 })
    await w.post("operation_2")
    expect(w.payment.refunds).toHaveLength(1)
    expect(w.transactions).toHaveLength(1)
  })

  it("refuses a cleared key (tombstone), including a request already in flight, while a new key proceeds", async () => {
    const w = world()
    failOnce(w)
    await expect(w.post()).rejects.toMatchObject({ message: expect.stringContaining("gateway declined") })
    await w.clear()
    expect(Object.values(w.payment.metadata.staff_refund_operations)).toEqual([expect.objectContaining({ cleared: true })])
    // A request that read the old key before the clear committed only takes the order lock afterwards.
    await expect(w.post()).rejects.toMatchObject({ type: "invalid_data", code: "refund_not_started", message: expect.stringMatching(/cleared; start a new refund/) })
    expect(w.refundPayment).toHaveBeenCalledTimes(1)
    expect(w.payment.refunds).toHaveLength(0)
    expect(w.transactions).toHaveLength(0)
    // The tombstone does not block later work: a new key proceeds, and the cleared key stays refused.
    await w.post("operation_2")
    expect(w.payment.refunds).toHaveLength(1)
    await expect(w.post()).rejects.toMatchObject({ message: expect.stringMatching(/cleared/) })
    expect(w.payment.refunds).toHaveLength(1)
  })

  const loseAcknowledgement = async (w: ReturnType<typeof world>) => {
    const update = w.updatePayment.getMockImplementation()!
    w.updatePayment.mockImplementationOnce(update).mockRejectedValueOnce(new Error("acknowledgement unavailable"))
    await expect(w.post()).rejects.toMatchObject({ message: expect.stringContaining("acknowledgement unavailable") })
  }

  it("adopts a recorded refund whose acknowledgement was lost, then the same-key replay books it once with no second provider call", async () => {
    const w = world()
    await loseAcknowledgement(w)
    // Money moved, nothing booked: the retry says a recorded refund needs finishing, and a new key stays blocked.
    await expect(w.post()).rejects.toMatchObject({ code: "refund_recorded_unconfirmed" })
    await expect(w.post("operation_2")).rejects.toMatchObject({ message: expect.stringMatching(/uncertain outcome/) })
    expect(w.transactions).toHaveLength(0)
    const res = await w.clear({ note: "Gateway shows the refund was sent" })
    expect(res.json).toHaveBeenCalledWith({ cleared: 0, adopted: 1 })
    expect(Object.values(w.payment.metadata.staff_refund_operations)).toEqual([expect.objectContaining({ refund_id: w.payment.refunds[0].id })])
    expect(res.locals.staffAudit).toMatchObject({ action: "payments.refund_unconfirmed_cleared", changes: { cleared: 0, adopted: 1 } })
    await w.post()
    expect(w.refundPayment).toHaveBeenCalledTimes(1)
    expect(w.payment.refunds).toHaveLength(1)
    expect(w.transactions).toHaveLength(1)
    // Replaying again stays a single booking, and a new key now proceeds.
    await w.post()
    expect(w.transactions).toHaveLength(1)
    expect(w.refundPayment).toHaveBeenCalledTimes(1)
  })

  it("a second adopt is a no-op that refuses and changes nothing", async () => {
    const w = world()
    await loseAcknowledgement(w)
    await w.clear()
    const before = JSON.stringify(w.payment.metadata)
    const notes = w.notes.length
    await expect(w.clear()).rejects.toMatchObject({ message: expect.stringMatching(/no unconfirmed refund/) })
    expect(JSON.stringify(w.payment.metadata)).toBe(before)
    expect(w.notes).toHaveLength(notes)
  })

  it("writes the order note before changing the intent, and a failed note changes nothing", async () => {
    const w = world()
    failOnce(w)
    await expect(w.post()).rejects.toBeTruthy()
    const order: string[] = []
    const update = w.updatePayment.getMockImplementation()!
    w.updatePayment.mockImplementation(async (input: any) => { order.push("update"); return update(input) })
    const create = w.notes.push.bind(w.notes)
    w.notes.push = ((...rows: any[]) => { order.push("note"); return create(...rows) }) as never
    await w.clear()
    expect(order).toEqual(["note", "update"])
    // Note failure: nothing changes and a retry still works.
    const f = world()
    failOnce(f)
    await expect(f.post()).rejects.toBeTruthy()
    const before = JSON.stringify(f.payment.metadata)
    f.noteFails.value = true
    await expect(f.clear()).rejects.toMatchObject({ message: expect.stringMatching(/nothing was changed/) })
    expect(JSON.stringify(f.payment.metadata)).toBe(before)
    f.noteFails.value = false
    expect((await f.clear()).json).toHaveBeenCalledWith({ cleared: 1, adopted: 0 })
  })

  it("writes a follow-up note and rethrows when the metadata write fails after the note was saved", async () => {
    const w = world()
    failOnce(w)
    await expect(w.post()).rejects.toBeTruthy()
    const impl = w.updatePayment.getMockImplementation()!
    w.updatePayment.mockRejectedValueOnce(new Error("db down"))
    await expect(w.clear()).rejects.toMatchObject({ message: expect.stringMatching(/db down/) })
    expect(w.notes).toHaveLength(2)
    expect(w.notes[1].body).toMatch(/did not complete/)
    w.updatePayment.mockImplementation(impl)
    expect((await w.clear()).json).toHaveBeenCalledWith({ cleared: 1, adopted: 0 })
  })

  it("adopt also leaves no staff id in payment metadata", async () => {
    const w = world()
    await loseAcknowledgement(w)
    await w.clear()
    expect(JSON.stringify(w.payment.metadata)).not.toContain("staff_1")
  })

  it("refuses when there is nothing to clear and never touches an acknowledged refund", async () => {
    const w = world()
    await expect(w.clear()).rejects.toMatchObject({ message: expect.stringMatching(/no unconfirmed refund/) })
    await w.post()
    await expect(w.clear()).rejects.toMatchObject({ message: expect.stringMatching(/no unconfirmed refund/) })
    await w.post()
    expect(w.payment.refunds).toHaveLength(1)
  })

  it("requires a written reason", async () => {
    const w = world()
    failOnce(w)
    await expect(w.post()).rejects.toBeTruthy()
    await expect(w.clear({})).rejects.toBeTruthy()
    await expect(w.clear({ note: "no" })).rejects.toBeTruthy()
    await expect(w.clear({ note: "Gateway shows nothing", extra: 1 })).rejects.toBeTruthy()
    await expect(w.post("operation_2")).rejects.toMatchObject({ message: expect.stringMatching(/uncertain outcome/) })
  })

  it("records who cleared it, when and why, and annotates the activity log", async () => {
    const w = world()
    failOnce(w)
    await expect(w.post()).rejects.toBeTruthy()
    const res = await w.clear({ note: "  Gateway shows no refund  " })
    expect(w.notes).toEqual([expect.objectContaining({ target_type: "order", target_id: "order_1", author_id: "staff_1", kind: "system",
      body: expect.stringContaining("Reason: Gateway shows no refund") })])
    // Who and when live in the audit entry and the note, never in payment metadata.
    expect(JSON.stringify(w.payment.metadata)).not.toContain("staff_1")
    expect(w.payment.metadata.staff_refund_clears).toBeUndefined()
    expect(w.payment.metadata.staff_refund_adopts).toBeUndefined()
    expect(JSON.stringify(w.payment.metadata)).not.toContain("Gateway shows")
    expect(res.locals.staffAudit).toMatchObject({ action: "payments.refund_unconfirmed_cleared", targetType: "payment", targetId: "pay_1" })
  })

  it("takes the order lock", async () => {
    const w = world()
    failOnce(w)
    await expect(w.post()).rejects.toBeTruthy()
    w.execute.mockClear()
    await w.clear()
    expect(w.execute).toHaveBeenCalledWith("order_1", expect.any(Function), expect.anything())
  })

  it("keeps other payment metadata when the refund is acknowledged", async () => {
    const w = world()
    w.payment.metadata.keep = "me"
    await w.post()
    expect(w.updatePayment.mock.calls.at(-1)![0].metadata).toMatchObject({ keep: "me" })
    expect(w.payment.metadata.keep).toBe("me")
  })
})

describe("a sub-cent capture on one payment of a two-payment order (PS8 b)", () => {
  function twoPayments() {
    const w = world()
    const a = w.payment
    Object.assign(a, { amount: 23.386, raw_amount: raw(23.386), captures: [{ id: "cap_1", amount: 23.386, raw_amount: raw(23.386) }] })
    const b = { ...structuredClone(a), id: "pay_2", amount: 10, raw_amount: raw(10), metadata: {} as Record<string, any>,
      captures: [{ id: "cap_2", amount: 10, raw_amount: raw(10) }], refunds: [] as any[] }
    const payments = [a, b]
    Object.assign(w.order, { total: 33.386, item_subtotal: 33.39 })
    w.order.payment_collections[0] = { ...w.order.payment_collections[0], captured_amount: 33.386, payments }
    const find = (id: string) => payments.find((row) => row.id === id)!
    let n = 0
    const refundPayment = jest.fn(async (input: any) => {
      const target = find(input.payment_id)
      target.refunds.push({ id: `ref_${++n}`, amount: Number(input.amount), raw_amount: raw(input.amount), note: input.note, metadata: input.metadata, created_by: input.created_by })
      w.order.payment_collections[0].refunded_amount += Number(input.amount)
      return structuredClone(target)
    })
    w.scope.register(Modules.PAYMENT, { resolve: () => ({
      retrievePayment: async (id: string) => structuredClone(find(id)),
      refundPayment,
      updatePayment: async (input: any) => { const target = find(input.id); target.metadata = deepMerge(target.metadata, structuredClone(input.metadata)); return structuredClone(target) },
    }) } as never)
    const refund = (paymentId: string, amount: number, key: string) => allocatedRefundPaymentWorkflow(w.scope).run({ input: {
      order_id: "order_1", payment_id: paymentId, amount, operation_key: key,
      note: allocationNote({ items_cents: Math.round(amount * 100), shipping_cents: 0, tax_cents: 0, return_links: [] }),
    } })
    return { w, a, b, refund, refundPayment }
  }

  it("refuses a whole-cent amount whose sub-cent remainder would round to another cent, naming the amount to enter", async () => {
    const { a, refund, refundPayment } = twoPayments()
    await expect(refund("pay_1", 23.38, "operation_a1")).rejects.toMatchObject({ code: "refund_not_started", message: expect.stringContaining("23.39") })
    expect(refundPayment).not.toHaveBeenCalled()
    expect(a.refunds).toEqual([])
    expect(a.metadata.staff_refund_operations).toBeUndefined()
  })

  it("settles the remainder at the amount that matches its allocation, and a later partial refund on the other payment still works", async () => {
    const { a, b, refund } = twoPayments()
    await refund("pay_1", 23.39, "operation_a1")
    expect(a.refunds.map((row) => row.amount)).toEqual([23.386])
    expect(a.refunds[0].metadata.rewards_allocation.items_cents).toBe(2339)
    await refund("pay_2", 5, "operation_b1")
    expect(b.refunds.map((row) => row.amount)).toEqual([5])
  })
})

describe("the refund credit line of a settled sub-cent refund carries the exact amount", () => {
  // Medusa: pending_difference = (original total - credit lines) - (captured - refunded), unrounded.
  const pendingOf = (w: ReturnType<typeof world>) => {
    const { MathBN } = require("@medusajs/framework/utils")
    const credits = w.creditLines.reduce((sum: any, row: any) => MathBN.add(sum, row.raw_amount?.value ?? row.amount), MathBN.convert(0))
    const captured = w.payment.captures.reduce((sum: any, row: any) => MathBN.add(sum, row.raw_amount.value), MathBN.convert(0))
    const refunded = w.payment.refunds.reduce((sum: any, row: any) => MathBN.add(sum, row.raw_amount.value), MathBN.convert(0))
    return MathBN.sub(MathBN.sub(w.order.total, credits), MathBN.sub(captured, refunded))
  }
  function subCent(captured: number | string) {
    const w = world()
    Object.assign(w.payment, { amount: Number(captured), raw_amount: raw(captured), captures: [{ id: "cap_1", amount: Number(captured), raw_amount: raw(captured) }] })
    Object.assign(w.order, { total: captured, item_subtotal: Number(captured) })
    w.order.payment_collections[0].captured_amount = Number(captured)
    const refund = async (amount: number, key: string) => {
      w.order.summary.pending_difference = pendingOf(w).toNumber()
      ;(w.order.summary as any).raw_pending_difference = { value: pendingOf(w).toFixed(), precision: 20 }
      return allocatedRefundPaymentWorkflow(w.scope).run({ input: { order_id: "order_1", payment_id: "pay_1", amount, operation_key: key,
        note: allocationNote({ items_cents: Math.round(amount * 100), shipping_cents: 0, tax_cents: 0, return_links: [] }) } })
    }
    return { w, refund }
  }

  it("a 23.386 capture refunded 23.39 leaves the order balanced, and a replay changes nothing", async () => {
    const { w, refund } = subCent(23.386)
    await refund(23.39, "operation_s1")
    expect(w.payment.refunds.map((row) => row.amount)).toEqual([23.386])
    expect(w.payment.refunds[0].metadata.rewards_allocation.items_cents).toBe(2339)
    expect(w.creditLines.map((row) => row.amount)).toEqual([23.386])
    expect(w.transactions.map((row) => Number(row.amount))).toEqual([-23.386])
    expect(pendingOf(w).toNumber()).toBe(0)
    await refund(23.39, "operation_s1")
    expect(w.refundPayment).toHaveBeenCalledTimes(1)
    expect(w.creditLines).toHaveLength(1)
    expect(w.transactions).toHaveLength(1)
    expect(pendingOf(w).toNumber()).toBe(0)
  })

  it("a 10.002 capture refunded 10.00 then 0.01 writes an exact 0.002 credit line and balances", async () => {
    const { w, refund } = subCent(10.002)
    // An earlier acknowledged 10.00 refund (made before the settle rule) left a 0.002 residue.
    const op = { request: "earlier", credit_cents: 1000 }
    w.payment.refunds.push({ id: "ref_0", amount: 10, raw_amount: raw(10), metadata: { staff_refund_operation: { key: "earlier", ...op },
      rewards_allocation: { items_cents: 1000, shipping_cents: 0, tax_cents: 0, return_links: [] } } })
    w.payment.metadata.staff_refund_operations = { earlier: { ...op, refund_id: "ref_0" } }
    w.creditLines.push({ id: "credit_0", amount: 10, reference: "refund", reference_id: "ref_0" })
    w.order.payment_collections[0].refunded_amount = 10
    await refund(0.01, "operation_s2")
    expect(w.payment.refunds.map((row) => row.amount)).toEqual([10, 0.002])
    expect(w.payment.refunds[1].metadata.rewards_allocation).toMatchObject({ items_cents: 0, shipping_cents: 0, tax_cents: 0 })
    expect(w.creditLines.map((row) => row.amount)).toEqual([10, 0.002])
    expect(pendingOf(w).toNumber()).toBe(0)
    await refund(0.01, "operation_s2")
    expect(w.refundPayment).toHaveBeenCalledTimes(1)
    expect(w.creditLines).toHaveLength(2)
    expect(pendingOf(w).toNumber()).toBe(0)
  })

  it("repairs a missing exact credit line on replay with the same exact amount", async () => {
    const { w, refund } = subCent(23.386)
    w.confirmOrderChange.mockRejectedValueOnce(new Error("order confirmation unavailable"))
    await expect(refund(23.39, "operation_s1")).rejects.toMatchObject({ message: "order confirmation unavailable" })
    await refund(23.39, "operation_s1")
    expect(w.refundPayment).toHaveBeenCalledTimes(1)
    expect(w.creditLines.map((row) => row.amount)).toEqual([23.386])
  })

  // A JS number keeps ~16 significant digits; Medusa keeps 20 decimals. The settle must reach Medusa exactly.
  const balanceOf = (w: ReturnType<typeof world>) => MathBN.sub(
    w.payment.captures.reduce((sum: any, row: any) => MathBN.add(sum, row.raw_amount.value), MathBN.convert(0)),
    w.payment.refunds.reduce((sum: any, row: any) => MathBN.add(sum, row.raw_amount.value), MathBN.convert(0)))

  it("a 28.97000000000000000001 capture refunded 28.97 ends at exactly 0 and cancellation is allowed", async () => {
    const { w, refund } = subCent("28.97000000000000000001")
    await refund(28.97, "operation_x1")
    expect(w.refundPayment.mock.calls[0][0].amount).toBe("28.97000000000000000001")
    expect(MathBN.eq(balanceOf(w), 0)).toBe(true)
    expect(w.actions.map((row) => row.amount)).toEqual(["28.97000000000000000001"])
    expect(w.transactions.map((row) => row.amount)).toEqual(["-28.97000000000000000001"])
    expect(MathBN.eq(pendingOf(w), 0)).toBe(true)
    await expect(assertOrderCancellationSafe(w.scope, "order_1", ["pay_1"])).resolves.toBeUndefined()
    await refund(28.97, "operation_x1")
    expect(w.refundPayment).toHaveBeenCalledTimes(1)
    expect(w.creditLines).toHaveLength(1)
    expect(w.transactions).toHaveLength(1)
    expect(MathBN.eq(balanceOf(w), 0)).toBe(true)
  })

  it("a 26.33333333333333333333 capture refunded 26.33 ends at exactly 0, never negative", async () => {
    const { w, refund } = subCent("26.33333333333333333333")
    await refund(26.33, "operation_x2")
    expect(w.refundPayment.mock.calls[0][0].amount).toBe("26.33333333333333333333")
    expect(MathBN.eq(balanceOf(w), 0)).toBe(true)
    expect(w.actions.map((row) => row.amount)).toEqual(["26.33333333333333333333"])
    expect(MathBN.eq(pendingOf(w), 0)).toBe(true)
    await expect(assertOrderCancellationSafe(w.scope, "order_1", ["pay_1"])).resolves.toBeUndefined()
  })

  it("a lost exact credit line is repaired on replay with the exact remainder, and the intent stores it as a string", async () => {
    const { w, refund } = subCent("26.33333333333333333333")
    w.confirmOrderChange.mockRejectedValueOnce(new Error("order confirmation unavailable"))
    await expect(refund(26.33, "operation_x3")).rejects.toMatchObject({ message: "order confirmation unavailable" })
    const intent = Object.values(w.payment.metadata.staff_refund_operations)[0] as any
    expect(intent.credit_amount).toBe("26.33333333333333333333")
    await refund(26.33, "operation_x3")
    expect(w.refundPayment).toHaveBeenCalledTimes(1)
    expect(w.actions.map((row) => row.amount)).toEqual(["26.33333333333333333333"])
    expect(w.creditLines).toHaveLength(1)
    expect(MathBN.eq(pendingOf(w), 0)).toBe(true)
  })
})

describe("cancelling an order with a verified crypto payment", () => {
  // Core cancelPaymentStep swallows the crypto provider's refusal, and capture then skips the canceled order.
  // Cancellation must wait until the payment is captured and refunded, or the received coins are stranded.
  function crypto(captured: boolean) {
    const w = world()
    Object.assign(w.payment, {
      provider_id: "pp_crypto_default",
      data: { session_id: "ps_1", chain: "ethereum", tx: { hash: "0xabc", status: "confirmed" }, verification: { signature: "sig" } },
      captures: captured ? w.payment.captures : [],
      captured_at: captured ? new Date().toISOString() : null,
    })
    return w
  }
  const cancel = async (w: ReturnType<typeof world>) => {
    const req = { scope: w.scope, params: { id: "order_1" }, auth_context: { actor_id: "staff_1" }, queryConfig: { fields: ["id"] } }
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
    await CANCEL(req as never, res as never)
    return res
  }

  it("refuses while the verified transfer has no capture, before native cancellation runs", async () => {
    const w = crypto(false)
    await expect(assertOrderCancellationSafe(w.scope, "order_1", ["pay_1"])).rejects.toMatchObject({
      message: "Capture the crypto payment first, then refund it through the Refund form, then cancel.",
      type: "not_allowed",
    })
    mockNativeCancel.mockClear()
    await expect(cancel(w)).rejects.toMatchObject({ message: expect.stringMatching(/^Capture the crypto payment first/) })
    expect(mockNativeCancel).not.toHaveBeenCalled()
  })

  it("refuses a submitted transfer the provider would also refuse to cancel", async () => {
    const w = crypto(false)
    ;(w.payment as any).data = { session_id: "ps_1", chain: "ethereum", tx: { hash: "0xabc", status: "pending" } }
    await expect(assertOrderCancellationSafe(w.scope, "order_1", ["pay_1"])).rejects.toMatchObject({ type: "not_allowed" })
  })

  it("allows a crypto payment with no transfer, and a canceled one", async () => {
    const w = crypto(false)
    ;(w.payment as any).data = { session_id: "ps_1", chain: "ethereum" }
    await expect(assertOrderCancellationSafe(w.scope, "order_1", ["pay_1"])).resolves.toBeUndefined()
    const canceled = crypto(false)
    ;(canceled.payment as any).canceled_at = new Date().toISOString()
    await expect(assertOrderCancellationSafe(canceled.scope, "order_1", ["pay_1"])).resolves.toBeUndefined()
  })

  it("refuses a captured payment until it is refunded, then allows cancellation", async () => {
    const w = crypto(true)
    await expect(assertOrderCancellationSafe(w.scope, "order_1", ["pay_1"])).rejects.toMatchObject({
      message: "Refund the captured payment first (Refund form), then cancel.",
    })
    await w.post("operation_c1", { amount: 100 })
    await expect(assertOrderCancellationSafe(w.scope, "order_1", ["pay_1"])).resolves.toBeUndefined()
    mockNativeCancel.mockClear()
    await cancel(w)
    expect(mockNativeCancel).toHaveBeenCalledTimes(1)
  })
})
