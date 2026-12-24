import { createTtlMemo } from "../ttl-memo"

describe("createTtlMemo", () => {
  it("shares one build inside the time limit and rebuilds after it", async () => {
    const memo = createTtlMemo<number>(1000)
    let n = 0
    const build = async () => ++n
    expect(await memo.get("a", build, 0)).toBe(1)
    expect(await memo.get("a", build, 999)).toBe(1)
    expect(await memo.get("a", build, 1000)).toBe(2)
  })

  it("clear drops everything so the next read rebuilds (a catalog change must not be answered from the memo)", async () => {
    const memo = createTtlMemo<number>(60_000)
    let n = 0
    const build = async () => ++n
    await memo.get("a", build, 0)
    memo.clear()
    expect(memo.size()).toBe(0)
    expect(await memo.get("a", build, 1)).toBe(2)
  })

  it("forgets a build that failed, and caps the number of keys", async () => {
    const memo = createTtlMemo<number>(60_000, 2)
    await expect(memo.get("bad", () => Promise.reject(new Error("x")), 0)).rejects.toThrow()
    await Promise.resolve()
    expect(memo.size()).toBe(0)
    await memo.get("a", async () => 1, 0)
    await memo.get("b", async () => 2, 0)
    await memo.get("c", async () => 3, 0)
    expect(memo.size()).toBe(2)
  })
})
