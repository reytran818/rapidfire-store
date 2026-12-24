import { EventEmitter } from "node:events"
import { ContainerRegistrationKeys, createMedusaContainer, Modules } from "@medusajs/framework/utils"
import { lockOrderForCapture, lockOrderForCollectionCapture } from "../capture-lock"

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function fixture() {
  const scope = createMedusaContainer()
  const order = { id: "order_a", status: "pending" }
  const payment = { id: "pay_a", order: { id: "order_a" }, payment_collection: { order: { id: "order_a" } } }
  const attempted = deferred()
  let tail = Promise.resolve()
  scope.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph: async () => ({ data: [structuredClone(payment)] }) }) } as never)
  scope.register(Modules.ORDER, { resolve: () => ({ retrieveOrder: async () => structuredClone(order) }) } as never)
  scope.register(Modules.LOCKING, { resolve: () => ({ execute: async (key: string, work: () => Promise<unknown>) => {
    if (key === "order_a") return work()
    if (key !== "order-payment:order_a") throw new Error("Unexpected capture boundary")
    const before = tail
    const release = deferred()
    tail = release.promise
    attempted.resolve()
    await before
    try { return await work() } finally { release.resolve() }
  } }) } as never)
  const res = Object.assign(new EventEmitter(), { destroyed: false, end() {
    if (!this.destroyed) this.emit("finish")
    return this
  } })
  const request = { scope, params: { id: "pay_a" } }
  return { scope, order, payment, attempted, res, request }
}

it.each([false, true])("holds a core capture boundary until handler completion, disconnected=%s", async (disconnect) => {
  const w = fixture()
  const started = deferred()
  const middleware = lockOrderForCapture(w.request as never, w.res as never, started.resolve)
  await started.promise
  if (disconnect) {
    w.res.destroyed = true
    w.res.emit("close")
  }
  // A second staff action on the order must wait even after a client disconnect.
  let secondStarted = false
  const other = fixture()
  other.request.scope = w.scope
  const second = lockOrderForCapture(other.request as never, other.res as never, () => {
    secondStarted = true
    other.res.end()
  })
  await w.attempted.promise
  await new Promise((resolve) => setImmediate(resolve))
  expect(secondStarted).toBe(false)
  w.res.end()
  await middleware
  await second
  expect(secondStarted).toBe(true)
})

it("refuses a canceled order before admitting core capture", async () => {
  const w = fixture()
  w.order.status = "canceled"
  const next = jest.fn()
  await lockOrderForCapture(w.request as never, w.res as never, next)
  expect(next).toHaveBeenCalledTimes(1)
  expect(next.mock.calls[0][0]).toMatchObject({ message: expect.stringContaining("canceled") })
})

it("refuses a payment without an order instead of capturing without a boundary", async () => {
  const w = fixture()
  w.payment.payment_collection.order.id = ""
  const next = jest.fn()
  await lockOrderForCapture(w.request as never, w.res as never, next)
  expect(next).toHaveBeenCalledTimes(1)
  expect(next.mock.calls[0][0]).toMatchObject({ message: "Payment order not found" })
})

it("refuses collection Mark as paid on a canceled order before creating or capturing a payment", async () => {
  const w = fixture()
  w.order.status = "canceled"
  const next = jest.fn()
  await lockOrderForCollectionCapture(w.request as never, w.res as never, next)
  expect(next).toHaveBeenCalledTimes(1)
  expect(next.mock.calls[0][0]).toMatchObject({ message: expect.stringContaining("canceled") })
})
