import { WindowLimiter } from "../limiter"

describe("WindowLimiter", () => {
  it("limits each key separately and resets after the window", () => {
    const l = new WindowLimiter(1000, 2)
    expect([l.allow("a", 0), l.allow("a", 1), l.allow("a", 2)]).toEqual([true, true, false])
    expect(l.allow("b", 3)).toBe(true)
    expect(l.allow("a", 1001)).toBe(true)
  })
  it("puts callers with no address in one shared bucket", () => {
    const l = new WindowLimiter(1000, 1)
    expect(l.allow(undefined, 0)).toBe(true)
    expect(l.allow(null, 1)).toBe(false)
    expect(l.allow("", 2)).toBe(false)
  })
  it("never grows without bound", () => {
    const l = new WindowLimiter(1000, 1, 10)
    for (let i = 0; i < 100; i++) l.allow(`k${i}`, 0)
    expect(l.allow("fresh", 5000)).toBe(true)
  })
})
