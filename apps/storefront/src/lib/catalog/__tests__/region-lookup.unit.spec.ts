import { getRegionMap, resetRegionLookup } from "../region-lookup"

// QA 2026-12-08: first visits of product pages answered MIDDLEWARE_INVOCATION_FAILED / a bare 500 after 10 to 25 s.
// The middleware's region fetch had no time limit and threw on any backend error. It must never throw.

const REGIONS = { regions: [{ id: "reg_us", countries: [{ iso_2: "us" }] }] }
const res = (status: number, body: unknown = {}) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response
const ok = () => res(200, REGIONS)
const opts = (fetchImpl: typeof fetch, now = () => 1_000_000) => ({
  backendUrl: "http://backend.example.com",
  publishableKey: "pk_test",
  cacheId: "public",
  fetchImpl,
  timeoutMs: 50,
  pauseMs: 0,
  now,
})

beforeEach(() => resetRegionLookup())

it("maps countries to regions", async () => {
  const map = await getRegionMap(opts(jest.fn(async () => ok()) as unknown as typeof fetch))
  expect(map.get("us")?.id).toBe("reg_us")
})

it("retries once after a server error and then succeeds", async () => {
  const fetchImpl = jest.fn()
    .mockResolvedValueOnce(res(503))
    .mockResolvedValueOnce(ok())
  const map = await getRegionMap(opts(fetchImpl as unknown as typeof fetch))
  expect(fetchImpl).toHaveBeenCalledTimes(2)
  expect(map.get("us")?.id).toBe("reg_us")
})

it("never throws: two failures (error, network) give an empty map", async () => {
  const fetchImpl = jest.fn()
    .mockResolvedValueOnce(res(500))
    .mockRejectedValueOnce(new TypeError("fetch failed"))
  await expect(getRegionMap(opts(fetchImpl as unknown as typeof fetch))).resolves.toEqual(new Map())
})

it("gives up on a backend that does not answer within the attempt limit", async () => {
  const hang = jest.fn((_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))
  )
  const started = Date.now()
  const map = await getRegionMap(opts(hang as unknown as typeof fetch))
  expect(map.size).toBe(0)
  expect(hang).toHaveBeenCalledTimes(2)
  expect(Date.now() - started).toBeLessThan(2000)
})

it("keeps the last good map when a refresh fails, and does not ask again during the back-off", async () => {
  let t = 1_000_000
  const now = () => t
  await getRegionMap(opts(jest.fn(async () => ok()) as unknown as typeof fetch, now))
  t += 3600 * 1000 + 1
  const failing = jest.fn(async () => res(502))
  const map = await getRegionMap(opts(failing as unknown as typeof fetch, now))
  expect(map.get("us")?.id).toBe("reg_us")
  expect(failing).toHaveBeenCalledTimes(2)
  await getRegionMap(opts(failing as unknown as typeof fetch, now))
  expect(failing).toHaveBeenCalledTimes(2)
})
