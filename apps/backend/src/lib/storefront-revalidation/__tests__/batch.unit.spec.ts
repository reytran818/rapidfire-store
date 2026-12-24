import { createBatcher } from "../batch"

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

it("debounces bursts, deduplicates events and acknowledges only after delivery", async () => {
  const send = jest.fn().mockResolvedValue(undefined)
  const enqueue = createBatcher(send, { delayMs: 100, batchSize: 2 })
  let settled = false
  const a = enqueue({ name: "product.updated", id: "prod_a" }).then(() => { settled = true })
  const duplicate = enqueue({ name: "product.updated", id: "prod_a" })
  const b = enqueue({ name: "product.updated", id: "prod_b" })
  expect(send).not.toHaveBeenCalled()
  await jest.advanceTimersByTimeAsync(99)
  expect(settled).toBe(false)
  await jest.advanceTimersByTimeAsync(1)
  await Promise.all([a, duplicate, b])
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][0]).toHaveLength(2)
})

it("batches sequentially and preserves events arriving during delivery", async () => {
  let release!: () => void
  const send = jest.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve })).mockResolvedValue(undefined)
  const enqueue = createBatcher(send, { delayMs: 100, batchSize: 1 })
  const a = enqueue({ name: "price.updated", id: "price_a" })
  await jest.advanceTimersByTimeAsync(100)
  const b = enqueue({ name: "price.updated", id: "price_b" })
  await jest.advanceTimersByTimeAsync(100)
  expect(send).toHaveBeenCalledTimes(1)
  release()
  await a
  await jest.advanceTimersByTimeAsync(100)
  await b
  expect(send.mock.calls.map((c) => c[0][0].id)).toEqual(["price_a", "price_b"])
})

it("retries with exponential backoff and rejects for event-bus retry on exhaustion", async () => {
  const send = jest.fn().mockRejectedValue(new Error("unavailable"))
  const enqueue = createBatcher(send, { delayMs: 100, retryMs: 200, attempts: 3 })
  const result = enqueue({ name: "product.updated", id: "prod_a" }).catch(() => "failed")
  await jest.advanceTimersByTimeAsync(100)
  expect(send).toHaveBeenCalledTimes(1)
  await jest.advanceTimersByTimeAsync(200)
  expect(send).toHaveBeenCalledTimes(2)
  await jest.advanceTimersByTimeAsync(400)
  expect(await result).toBe("failed")
  expect(send).toHaveBeenCalledTimes(3)
})
