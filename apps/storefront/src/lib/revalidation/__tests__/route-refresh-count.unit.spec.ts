import { reloadShellAfter, routeRefreshCount } from "../route-refresh"

describe("routeRefreshCount", () => {
  it("counts bumps and tells subscribers (the static shell reloads its personal state on it)", () => {
    const listener = jest.fn()
    const off = routeRefreshCount.subscribe(listener)
    const before = routeRefreshCount.get()
    routeRefreshCount.bump()
    routeRefreshCount.bump()
    expect(routeRefreshCount.get()).toBe(before + 2)
    expect(listener).toHaveBeenCalledTimes(2)
    off()
    routeRefreshCount.bump()
    expect(listener).toHaveBeenCalledTimes(2)
  })
  it("starts at 0 for the server render so hydration matches", () => {
    expect(routeRefreshCount.getServer()).toBe(0)
  })
})

// Signing in on the account page opens no new page, so nothing else tells the header and the bag to read again.
it("reads the bag again after a sign-in that worked, and only then", async () => {
  const before = routeRefreshCount.get()
  const answers = [{ state: "error" }, null, { state: "verification_required" }, { state: "success" }]
  const signIn = reloadShellAfter(async (n: number) => answers[n])
  for (const n of [0, 1, 2]) expect(await signIn(n)).toBe(answers[n])
  expect(routeRefreshCount.get()).toBe(before)
  expect(await signIn(3)).toBe(answers[3])
  expect(routeRefreshCount.get()).toBe(before + 1)
})
