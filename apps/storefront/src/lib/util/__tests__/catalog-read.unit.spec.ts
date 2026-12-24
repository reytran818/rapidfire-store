import { isRetryableReadError, readCatalog } from "../catalog-read"

// QA 2026-12-08: product pages answered a bare 500 on the first visit and 200 on the next one.

it("returns the first successful answer", async () => {
  const read = jest.fn(async () => "ok")
  await expect(readCatalog(read, { pauseMs: 0 })).resolves.toBe("ok")
  expect(read).toHaveBeenCalledTimes(1)
})

it("retries once after a server error or a network error", async () => {
  const read = jest.fn()
    .mockRejectedValueOnce(Object.assign(new Error("Bad gateway"), { status: 502 }))
    .mockResolvedValueOnce("ok")
  await expect(readCatalog(read, { pauseMs: 0 })).resolves.toBe("ok")
  const net = jest.fn().mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce("ok")
  await expect(readCatalog(net, { pauseMs: 0 })).resolves.toBe("ok")
})

it("gives every attempt its own signal, so Next does not hand the retry the memoized failed fetch", async () => {
  const signals: AbortSignal[] = []
  const read = jest.fn(async (signal: AbortSignal) => {
    signals.push(signal)
    if (signals.length === 1) throw new TypeError("fetch failed")
    return "ok"
  })
  await readCatalog(read, { pauseMs: 0 })
  expect(signals).toHaveLength(2)
  expect(signals[0]).not.toBe(signals[1])
})

it("stops a slow attempt at its time limit and tries again", async () => {
  let calls = 0
  const read = jest.fn(() => {
    calls += 1
    return calls === 1 ? new Promise<string>(() => undefined) : Promise.resolve("ok")
  })
  const started = Date.now()
  await expect(readCatalog(read, { timeoutMs: 30, pauseMs: 0 })).resolves.toBe("ok")
  // The first attempt stops at the 250 ms floor (FETCH_FLOOR_MS), far below the 8 s default; slack for a loaded machine.
  expect(Date.now() - started).toBeLessThan(3000)
})

it("rethrows after the last attempt, so the page is not stored", async () => {
  const read = jest.fn(async () => { throw Object.assign(new Error("Service unavailable"), { status: 503 }) })
  await expect(readCatalog(read, { pauseMs: 0 })).rejects.toThrow("Service unavailable")
  expect(read).toHaveBeenCalledTimes(2)
})

it("does not retry a refusal", async () => {
  const read = jest.fn(async () => { throw Object.assign(new Error("Not found"), { status: 404 }) })
  await expect(readCatalog(read, { pauseMs: 0 })).rejects.toThrow("Not found")
  expect(read).toHaveBeenCalledTimes(1)
  expect(isRetryableReadError({ status: 429 })).toBe(true)
  expect(isRetryableReadError({ status: 400 })).toBe(false)
})

it("handles the losing attempt's own rejection, so a timed-out read is never an unhandled rejection", async () => {
  // Promise.race attaches one handler; readCatalog must attach its own, because the race is already settled when the
  // aborted read rejects (the storefront log showed "unhandledRejection: TimeoutError" on a slow backend).
  let handlers = 0
  const read = jest.fn(() => {
    const p = new Promise<string>(() => undefined)
    const then = p.then.bind(p)
    ;(p as { then: typeof p.then }).then = ((a?: never, b?: never) => {
      handlers += 1
      return then(a, b)
    }) as typeof p.then
    return p
  })
  await expect(readCatalog(read, { attempts: 1, timeoutMs: 10, pauseMs: 0, deadline: Date.now() + 5000 })).rejects.toThrow(/timed out/)
  expect(handlers).toBeGreaterThanOrEqual(2)
})
