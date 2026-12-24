const shortened: { revalidate?: number }[] = []
jest.mock("next/cache", () => ({
  unstable_cache: (fn: () => unknown, _keys: string[], opts: { revalidate?: number }) => {
    shortened.push(opts)
    return fn
  },
}))
import { keepBriefly, KEEP_BRIEFLY_LIMIT_MS, resetKeepBriefly } from "../keep-briefly"

let warn: jest.SpyInstance
beforeEach(() => {
  shortened.length = 0
  resetKeepBriefly()
  warn = jest.spyOn(console, "warn").mockImplementation(() => undefined)
})
afterEach(() => warn.mockRestore())

// Review speed-catalog-pages-fix1 finding 5: a decoration read that keeps failing turned every page into a 15 s
// regeneration with no log line. It now logs once per failure streak and stops shortening after a bounded time.
it("logs once per reason while a failure goes on, and shortens the render each time", async () => {
  for (let i = 0; i < 5; i++) await keepBriefly("deals", { bounded: true }, i * 15_000)
  expect(shortened).toHaveLength(5)
  expect(warn).toHaveBeenCalledTimes(1)
  expect(String(warn.mock.calls[0][0])).toContain("deals")
  await keepBriefly("reviews", { bounded: true }, 0)
  expect(warn).toHaveBeenCalledTimes(2)
})

it("stops shortening a bounded reason once it has failed for the limit, logging that once", async () => {
  let t = 0
  for (; t <= KEEP_BRIEFLY_LIMIT_MS; t += 60_000) await keepBriefly("deals", { bounded: true }, t)
  const before = shortened.length
  await keepBriefly("deals", { bounded: true }, t)
  await keepBriefly("deals", { bounded: true }, t + 15_000)
  expect(shortened).toHaveLength(before)
  expect(warn).toHaveBeenCalledTimes(2)
  // The listing itself is never bounded: a page that cannot show its products keeps retrying soon.
  for (let u = 0; u <= KEEP_BRIEFLY_LIMIT_MS + 60_000; u += 60_000) await keepBriefly("listing", {}, u)
  expect(shortened.length).toBeGreaterThan(before + Math.floor(KEEP_BRIEFLY_LIMIT_MS / 60_000))
})

it("starts a new streak once the reason has been quiet long enough (it recovered)", async () => {
  for (let t = 0; t <= KEEP_BRIEFLY_LIMIT_MS + 60_000; t += 60_000) await keepBriefly("deals", { bounded: true }, t)
  const count = shortened.length
  await keepBriefly("deals", { bounded: true }, KEEP_BRIEFLY_LIMIT_MS + 60 * 60_000)
  expect(shortened).toHaveLength(count + 1)
  expect(warn).toHaveBeenCalledTimes(3)
})
