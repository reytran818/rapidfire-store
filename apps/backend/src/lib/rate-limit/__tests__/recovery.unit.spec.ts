import { RedisRateLimitStore } from "../redis-store"

describe("Redis outage recovery", () => {
  afterEach(() => jest.restoreAllMocks())

  it.each(["take", "get", "set", "members", "record"] as const)(
    "recovers %s at the original deadline while requests continue during cooldown",
    async (operation) => {
      const now = jest.spyOn(Date, "now").mockReturnValue(0)
      const client = {
        eval: jest.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue([1, 1, 1000]),
        get: jest.fn().mockResolvedValue("value"),
        set: jest.fn().mockResolvedValue("OK"),
      }
      const connect = jest.fn().mockResolvedValue(client)
      const store = new RedisRateLimitStore(connect)
      const request = () => {
        switch (operation) {
          case "take": return store.take("rl:recovery:key", 1000, 1, 1)
          case "get": return store.get("rl:recovery:key")
          case "set": return store.set("rl:recovery:key", "value", 1000)
          case "members": return store.members("rl:recovery:key", 1000)
          case "record": return store.record("rl:recovery:key", "member", 1000)
        }
      }

      await expect(store.take("rl:recovery:key", 1000, 1, 1)).rejects.toThrow("rate limit store unavailable")
      for (const time of [10_000, 20_000, 29_999]) {
        now.mockReturnValue(time)
        await expect(request()).rejects.toThrow("rate limit store unavailable")
      }
      expect(client.eval).toHaveBeenCalledTimes(1)
      expect(client.get).not.toHaveBeenCalled()
      expect(client.set).not.toHaveBeenCalled()

      now.mockReturnValue(30_000)
      await request()
      now.mockReturnValue(40_000)
      await request()
      expect(connect).toHaveBeenCalledTimes(1)
    }
  )

  it("starts a new cooldown only when a command fails again after the deadline", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(0)
    const evalScript = jest.fn()
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockRejectedValueOnce(new Error("still unavailable"))
      .mockResolvedValue([1, 1, 1000])
    const store = new RedisRateLimitStore(async () => ({ eval: evalScript } as never))
    const request = () => store.take("rl:recovery:key", 1000, 1, 1)
    await expect(request()).rejects.toThrow("rate limit store unavailable")
    now.mockReturnValue(30_000)
    await expect(request()).rejects.toThrow("rate limit store unavailable")
    for (const time of [40_000, 50_000, 59_999]) {
      now.mockReturnValue(time)
      await expect(request()).rejects.toThrow("rate limit store unavailable")
    }
    expect(evalScript).toHaveBeenCalledTimes(2)
    now.mockReturnValue(60_000)
    await expect(request()).resolves.toMatchObject({ allowed: true })
    expect(evalScript).toHaveBeenCalledTimes(3)
  })

  it("retries a rejected connection factory after cooldown without caching its rejection", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(0)
    const evalScript = jest.fn().mockResolvedValue([1, 1, 1000])
    const connect = jest.fn()
      .mockRejectedValueOnce(new Error("connection unavailable"))
      .mockResolvedValue({ eval: evalScript })
    const store = new RedisRateLimitStore(connect)
    const request = () => store.take("rl:recovery:key", 1000, 1, 1)
    await expect(request()).rejects.toThrow("rate limit store unavailable")
    for (const time of [10_000, 20_000, 29_999]) {
      now.mockReturnValue(time)
      await expect(request()).rejects.toThrow("rate limit store unavailable")
    }
    expect(connect).toHaveBeenCalledTimes(1)
    now.mockReturnValue(30_000)
    await expect(request()).resolves.toMatchObject({ allowed: true })
    expect(connect).toHaveBeenCalledTimes(2)
  })
})
