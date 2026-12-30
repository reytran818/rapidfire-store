import { createPoolCache } from "../cart-tip-pool"

describe("cart tip pool cache", () => {
  it("loads once inside the lifetime, again after it, and shares concurrent loads", async () => {
    let t = 0
    const cache = createPoolCache<number>(45_000, 20, () => t)
    const load = jest.fn(async () => 1)
    await Promise.all([cache.get("a", load), cache.get("a", load)])
    expect(load).toHaveBeenCalledTimes(1)
    t = 44_999
    await cache.get("a", load)
    expect(load).toHaveBeenCalledTimes(1)
    t = 45_000
    await cache.get("a", load)
    expect(load).toHaveBeenCalledTimes(2)
  })
  it("is bounded and never keeps a failed load", async () => {
    const cache = createPoolCache<number>(45_000, 3, () => 0)
    for (const k of ["a", "b", "c", "d", "e"]) await cache.get(k, async () => 1)
    expect(cache.size()).toBe(3)
    const bad = jest.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce(2)
    await expect(cache.get("f", bad)).rejects.toThrow()
    await expect(cache.get("f", bad)).resolves.toBe(2)
  })
})
