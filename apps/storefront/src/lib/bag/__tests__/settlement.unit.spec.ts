import type { HttpTypes } from "@medusajs/types"
import { CartWriteCancelled, createCartSettlement } from "../settlement"

const cart = (total: number) => ({ id: "cart_test", total, items: [] }) as unknown as HttpTypes.StoreCart
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

it("reconciles rejected and unknown outcomes instead of settling an old cart", async () => {
  const read = deferred<HttpTypes.StoreCart>()
  const store = createCartSettlement(() => read.promise)
  const action = store.mutate(async () => { throw new Error("Lost response") })
  await Promise.resolve()
  expect(store.getSnapshot().unresolved).toBe(true)
  read.resolve(cart(32))
  await expect(action).rejects.toThrow("Lost response")
  expect(store.getSnapshot()).toMatchObject({ unresolved: false, cart: { total: 32 } })
})

it("ignores a reconciliation response overtaken by a newer request", async () => {
  const first = deferred<HttpTypes.StoreCart>()
  const second = deferred<HttpTypes.StoreCart>()
  const read = jest.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const store = createCartSettlement(read)
  const a = store.mutate(async () => "first")
  for (let i = 0; i < 10 && read.mock.calls.length === 0; i++) await Promise.resolve()
  expect(read).toHaveBeenCalledTimes(1)
  const b = store.mutate(async () => "second")
  first.resolve(cart(20))
  await a
  expect(store.getSnapshot().unresolved).toBe(true)
  second.resolve(cart(15))
  await b
  expect(store.getSnapshot().cart?.total).toBe(15)
})

it("keeps a failed read unresolved and permits an explicit retry", async () => {
  const read = jest.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(cart(30))
  const store = createCartSettlement(read)
  await store.mutate(async () => ({ ok: false }))
  expect(store.getSnapshot().unresolved).toBe(true)
  await store.reconcile()
  expect(store.getSnapshot()).toMatchObject({ unresolved: false, cart: { total: 30 } })
})

it("serializes every writer and settles only after the last queued action", async () => {
  const first = deferred<void>()
  const second = jest.fn(async () => undefined)
  const read = jest.fn(async () => cart(40))
  const store = createCartSettlement(read)
  const a = store.mutate(() => first.promise)
  const b = store.mutate(second)
  await Promise.resolve()
  expect(second).not.toHaveBeenCalled()
  expect(store.getSnapshot().unresolved).toBe(true)
  first.resolve()
  await Promise.all([a, b])
  expect(second).toHaveBeenCalledTimes(1)
  expect(read).toHaveBeenCalledTimes(1)
  expect(store.getSnapshot().cart?.total).toBe(40)
})

it("ignores an older read of the same revision and never revives a cleared cart", async () => {
  const old = deferred<HttpTypes.StoreCart | null>()
  const fresh = deferred<HttpTypes.StoreCart | null>()
  const read = jest.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
  let clock = 0
  const store = createCartSettlement(read, { now: () => clock })
  const a = store.reconcile()
  // A second read of the same revision starts only once the first has hung past its patience.
  clock = 60_000
  const b = store.reconcile()
  fresh.resolve(null)
  await b
  old.resolve(cart(50))
  await a
  expect(store.getSnapshot().cart).toBeNull()
})

it("lets a slow read finish instead of replacing it with every retry tick", async () => {
  // On a slow link one read takes longer than the bag's retry interval. Each tick used to start a new read that
  // made the one in flight obsolete, so no read could ever settle the bag ("Updating cart" forever).
  const reads = [deferred<HttpTypes.StoreCart>(), deferred<HttpTypes.StoreCart>(), deferred<HttpTypes.StoreCart>()]
  let n = 0
  const read = jest.fn(() => reads[n++].promise)
  const store = createCartSettlement(read)
  const action = store.mutate(async () => "added")
  for (let i = 0; i < 10 && read.mock.calls.length === 0; i++) await Promise.resolve()
  const tick1 = store.reconcile()
  const tick2 = store.reconcile()
  reads[0].resolve(cart(25))
  await Promise.all([action, tick1, tick2])
  expect(read).toHaveBeenCalledTimes(1)
  expect(store.getSnapshot()).toMatchObject({ unresolved: false, cart: { total: 25 } })
})

it("replaces a read that has hung past its patience", async () => {
  let clock = 0
  const hung = deferred<HttpTypes.StoreCart>()
  const read = jest.fn().mockReturnValueOnce(hung.promise).mockResolvedValueOnce(cart(18))
  const store = createCartSettlement(read, { now: () => clock, patienceMs: 15_000 })
  void store.refresh()
  await Promise.resolve()
  clock = 14_000
  await Promise.race([store.reconcile(), Promise.resolve()])
  expect(read).toHaveBeenCalledTimes(1)
  clock = 16_000
  await store.reconcile()
  expect(read).toHaveBeenCalledTimes(2)
  expect(store.getSnapshot()).toMatchObject({ unresolved: false, cart: { total: 18 } })
  // The abandoned read answering late changes nothing.
  hung.resolve(cart(99))
  await Promise.resolve()
  expect(store.getSnapshot().cart?.total).toBe(18)
})

it("a newer revision never reuses an older read in flight", async () => {
  const first = deferred<HttpTypes.StoreCart>()
  const read = jest.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(cart(12))
  const store = createCartSettlement(read)
  void store.refresh()
  await Promise.resolve()
  await store.refresh()
  expect(read).toHaveBeenCalledTimes(2)
  first.resolve(cart(50))
  await Promise.resolve()
  expect(store.getSnapshot()).toMatchObject({ unresolved: false, cart: { total: 12 } })
})

const flush = async (n = 20) => { for (let i = 0; i < n; i++) await Promise.resolve() }

it("releases a writer whose own read hangs forever once a replacement read settles the revision", async () => {
  let clock = 0
  const never = new Promise<HttpTypes.StoreCart>(() => undefined)
  const read = jest.fn().mockReturnValueOnce(never).mockResolvedValueOnce(cart(21))
  const store = createCartSettlement(read, { now: () => clock, patienceMs: 15_000 })
  let released = false
  const action = store.mutate(async () => "added").then((v) => { released = true; return v })
  await flush()
  expect(read).toHaveBeenCalledTimes(1)
  clock = 16_000
  await store.reconcile()
  await flush()
  expect(store.getSnapshot()).toMatchObject({ unresolved: false, cart: { total: 21 } })
  expect(released).toBe(true)
  await expect(action).resolves.toBe("added")
  expect(store.getSnapshot().active).toBe(0)
})

it("releases a refresh caller whose own read hangs forever once a replacement read settles", async () => {
  let clock = 0
  const never = new Promise<HttpTypes.StoreCart>(() => undefined)
  const read = jest.fn().mockReturnValueOnce(never).mockResolvedValueOnce(cart(5))
  const store = createCartSettlement(read, { now: () => clock })
  let released = false
  void store.refresh().then(() => { released = true })
  await flush()
  clock = 16_000
  await store.reconcile()
  await flush()
  expect(released).toBe(true)
})

it("settles when every read takes longer than its patience and retries tick every 3 s", async () => {
  // A 16 s read with a retry every 3 s: each replacement used to make the read in flight obsolete just before it
  // answered, so no successful read could ever settle the bag.
  let clock = 0
  const due: Array<{ at: number; resolve: () => void }> = []
  const read = jest.fn(() => new Promise<HttpTypes.StoreCart>((resolve) => {
    const total = read.mock.calls.length
    due.push({ at: clock + 16_000, resolve: () => resolve(cart(total)) })
  }))
  const store = createCartSettlement(read, { now: () => clock, patienceMs: 15_000 })
  let released = false
  void store.mutate(async () => "added").then(() => { released = true })
  await flush()
  for (clock = 0; clock <= 40_000 && !released; clock += 1_000) {
    for (const d of due.filter((d) => d.at <= clock)) { due.splice(due.indexOf(d), 1); d.resolve() }
    await flush()
    if (clock > 0 && clock % 3_000 === 0 && store.getSnapshot().unresolved) void store.reconcile()
    await flush()
  }
  expect(store.getSnapshot().unresolved).toBe(false)
  expect(released).toBe(true)
  expect(clock).toBeLessThanOrEqual(17_000)
})

// Review cart-live-fixes-2, finding 1: the action's own answer must reach the caller before reconciliation, and no
// caller may stay blocked when its first read hangs and every replacement read fails.
it("hands the action's result to onResult before reconciliation is awaited", async () => {
  const read = deferred<HttpTypes.StoreCart>()
  const store = createCartSettlement(() => read.promise)
  const seen: string[] = []
  let returned = false
  const action = store.mutate(async () => "refused", { onResult: (value) => seen.push(value) })
    .then((v) => { returned = true; return v })
  await flush()
  // The reconciliation read is still pending: the caller has not returned, but the result is already known.
  expect(seen).toEqual(["refused"])
  expect(returned).toBe(false)
  expect(store.getSnapshot().unresolved).toBe(true)
  read.resolve(cart(10))
  await expect(action).resolves.toBe("refused")
  expect(seen).toEqual(["refused"])
})

it("does not call onResult when the action throws", async () => {
  const store = createCartSettlement(async () => cart(1))
  const onResult = jest.fn()
  await expect(store.mutate(async () => { throw new Error("Lost") }, { onResult })).rejects.toThrow("Lost")
  expect(onResult).not.toHaveBeenCalled()
})

it("keeps writes serialized when onResult runs early", async () => {
  const read = deferred<HttpTypes.StoreCart>()
  const store = createCartSettlement(() => read.promise)
  const order: string[] = []
  const a = store.mutate(async () => { order.push("a"); return "a" }, { onResult: () => order.push("a:result") })
  const b = store.mutate(async () => { order.push("b"); return "b" })
  await flush()
  expect(order).toEqual(["a", "a:result", "b"])
  read.resolve(cart(3))
  await Promise.all([a, b])
})

it("releases a caller whose first read hangs once a replacement read of the same revision fails", async () => {
  let clock = 0
  const never = new Promise<HttpTypes.StoreCart>(() => undefined)
  const read = jest.fn().mockReturnValueOnce(never).mockRejectedValueOnce(new Error("Offline"))
  const store = createCartSettlement(read, { now: () => clock, patienceMs: 15_000, waitMs: 10 ** 9 })
  let released = false
  const action = store.mutate(async () => "refused").then((v) => { released = true; return v })
  await flush()
  expect(released).toBe(false)
  clock = 16_000
  await store.reconcile()
  await flush()
  expect(read).toHaveBeenCalledTimes(2)
  expect(released).toBe(true)
  await expect(action).resolves.toBe("refused")
  // Nothing proved the cart: money stays unresolved and the writer slot is free.
  expect(store.getSnapshot()).toMatchObject({ unresolved: true, active: 0 })
})

it("bounds a caller's wait when every read hangs, and a late answer still settles", async () => {
  jest.useFakeTimers()
  try {
    const late = deferred<HttpTypes.StoreCart>()
    const store = createCartSettlement(() => late.promise, { waitMs: 5_000 })
    let released = false
    const action = store.mutate(async () => "added").then((v) => { released = true; return v })
    await flush()
    jest.advanceTimersByTime(4_999)
    await flush()
    expect(released).toBe(false)
    jest.advanceTimersByTime(1)
    await flush()
    expect(released).toBe(true)
    await action
    expect(store.getSnapshot().unresolved).toBe(true)
    late.resolve(cart(7))
    await flush()
    expect(store.getSnapshot()).toMatchObject({ unresolved: false, cart: { total: 7 } })
  } finally {
    jest.useRealTimers()
  }
})

// Review cart-live-fixes-4: a cart replacement resets the settlement while a write of the OLD cart may still be in
// flight. That write's late finish must not decrement the new cart's writer count, start a read for it, or hand its
// answer to the caller as current, and a new write must not wait behind it.
it("ignores a write of the cart before a reset: its finish leaves the new cart's state alone", async () => {
  const oldWrite = deferred<string>()
  const newRead = deferred<HttpTypes.StoreCart>()
  const read = jest.fn().mockReturnValueOnce(newRead.promise)
  const store = createCartSettlement(read)
  const results: string[] = []
  const old = store.mutate(() => oldWrite.promise, { onResult: (value) => results.push(value) })
  await Promise.resolve()
  expect(store.getSnapshot().active).toBe(1)
  store.reset()
  expect(store.getSnapshot()).toMatchObject({ active: 0, unresolved: false, cart: undefined })
  // A write of the new cart runs at once, not behind the old one.
  const fresh = store.mutate(async () => "new")
  for (let i = 0; i < 10 && read.mock.calls.length === 0; i++) await Promise.resolve()
  expect(read).toHaveBeenCalledTimes(1)
  expect(store.getSnapshot().active).toBe(0)
  oldWrite.resolve("old")
  await old
  // The old write's onResult is not delivered, and its finish changes no count and starts no read.
  expect(results).toEqual([])
  expect(store.getSnapshot().active).toBe(0)
  expect(read).toHaveBeenCalledTimes(1)
  newRead.resolve({ ...cart(9), id: "cart_new" } as HttpTypes.StoreCart)
  await fresh
  expect(store.getSnapshot()).toMatchObject({ unresolved: false, active: 0, cart: { id: "cart_new" } })
})

// Review cart-live-fixes-5: a write QUEUED (not yet started) behind an in-flight one when the cart is replaced belongs
// to the old cart. It must never be sent: the server action resolves its target from the current cookie, so running it
// would write the old cart's quantity into the new cart.
it("never starts a write queued before a reset, and rejects its caller as cancelled", async () => {
  const first = deferred<string>()
  const read = jest.fn().mockResolvedValue(cart(1))
  const store = createCartSettlement(read)
  const queued = jest.fn(async () => "queued")
  const inFlight = store.mutate(() => first.promise)
  const waiting = store.mutate(queued)
  await Promise.resolve()
  store.reset()
  first.resolve("first")
  await inFlight
  await expect(waiting).rejects.toBeInstanceOf(CartWriteCancelled)
  expect(queued).not.toHaveBeenCalled()
  expect(store.getSnapshot()).toMatchObject({ active: 0, unresolved: false })
  expect(read).not.toHaveBeenCalled()
})
