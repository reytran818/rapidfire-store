import { routeRefreshCount } from "../route-refresh"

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
