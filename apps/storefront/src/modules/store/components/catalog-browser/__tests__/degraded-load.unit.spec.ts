import {
  DEGRADED_FIRST_JITTER_MS,
  DEGRADED_RETRY_JITTER_MS,
  DEGRADED_RETRY_MS,
  firstDelay,
  ListingReadError,
  loadDegraded,
  MAX_RETRY_AFTER_MS,
  retryAfterMs,
  retryDelay,
} from "../degraded-load"

// Review speed-catalog-pages finding 3: every visitor of a degraded page asks /api/catalog for the same view on an
// already slow backend. The asks are spread, retried once, and honour the server's Retry-After.
it("spreads the first ask and the one retry over bounded windows", () => {
  expect(firstDelay(() => 0)).toBe(0)
  expect(firstDelay(() => 0.999)).toBeLessThan(DEGRADED_FIRST_JITTER_MS)
  expect(retryDelay(new Error("x"), () => 0)).toBe(DEGRADED_RETRY_MS)
  expect(retryDelay(new Error("x"), () => 0.999)).toBeLessThan(DEGRADED_RETRY_MS + DEGRADED_RETRY_JITTER_MS)
  expect(retryDelay(new ListingReadError(429, 4000), () => 0)).toBe(4000)
  expect(retryDelay(new ListingReadError(429, 600_000), () => 0)).toBe(MAX_RETRY_AFTER_MS)
  expect(retryAfterMs("5")).toBe(5000)
  expect(retryAfterMs("soon")).toBeNull()
  expect(retryAfterMs(null)).toBeNull()
})

describe("loadDegraded", () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it("reads at most twice", async () => {
    const read = jest.fn().mockRejectedValue(new ListingReadError(503, null))
    const done = loadDegraded(read, new AbortController().signal, () => 0).catch((e) => e)
    await jest.advanceTimersByTimeAsync(DEGRADED_RETRY_MS)
    expect(await done).toBeInstanceOf(ListingReadError)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it("waits the server's Retry-After before the retry", async () => {
    const read = jest.fn().mockRejectedValueOnce(new ListingReadError(429, 5000)).mockResolvedValueOnce("ok")
    const done = loadDegraded(read, new AbortController().signal, () => 0)
    await jest.advanceTimersByTimeAsync(4999)
    expect(read).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(1)
    expect(await done).toBe("ok")
  })

  it("does not retry a client error other than 429, and stops when aborted", async () => {
    const bad = jest.fn().mockRejectedValue(new ListingReadError(400, null))
    await expect(loadDegraded(bad, new AbortController().signal, () => 0)).rejects.toBeInstanceOf(ListingReadError)
    expect(bad).toHaveBeenCalledTimes(1)
    const abort = new AbortController()
    const read = jest.fn().mockResolvedValue("ok")
    const done = loadDegraded(read, abort.signal, () => 0.5).catch((e) => e)
    abort.abort(new Error("gone"))
    expect(await done).toEqual(new Error("gone"))
    expect(read).not.toHaveBeenCalled()
  })
})
