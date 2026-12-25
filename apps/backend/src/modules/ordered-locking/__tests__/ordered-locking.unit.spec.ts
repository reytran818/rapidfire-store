import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Modules } from "@medusajs/framework/utils"
import provider, { OrderedLockingProvider } from ".."

/** Redis as the lock scripts of Medusa's provider see it, one short network trip away. */
function redis() {
  const locks = new Map<string, string>()
  const asked: string[] = []
  const trip = () => new Promise((resolve) => setTimeout(resolve, 1))
  return {
    locks,
    asked,
    defineCommand: () => undefined,
    acquireLock: async (key: string, owner: string) => {
      asked.push(`${owner} ${key}`)
      await trip()
      if (locks.has(key)) return 0
      locks.set(key, owner)
      return 1
    },
    releaseLock: async (key: string, owner: string) => {
      await trip()
      return locks.get(key) === owner && locks.delete(key) ? 1 : 0
    },
    extendLock: async () => 1,
  }
}
type Lock = {
  execute<T>(keys: string | string[], job: () => Promise<T>, args?: { timeout?: number; expire?: number }): Promise<T>
  acquire(keys: string | string[], args?: { ownerId?: string; expire?: number }): Promise<void>
}
const lockOn = (redisClient: ReturnType<typeof redis>) => new OrderedLockingProvider({ redisClient, prefix: "" }, {}) as unknown as Lock

it("lets any number of requests for the same two keys through, one at a time", async () => {
  const client = redis()
  const lock = lockOn(client)
  let inside = 0
  const done = await Promise.all(Array.from({ length: 12 }, (_, i) => lock.execute(i % 2 ? ["cart", "customer"] : ["customer", "cart"], async () => {
    expect(++inside).toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 2))
    inside--
    return i
  }, { timeout: 4 })))
  expect(done).toHaveLength(12)
  expect(client.locks.size).toBe(0)
})

it("asks for the second key only once it has the first", async () => {
  const client = redis()
  client.locks.set("a", "someone else")
  const waiting = lockOn(client).execute(["b", "a", "b"], async () => [...client.locks.keys()], { timeout: 4 })
  await new Promise((resolve) => setTimeout(resolve, 60))
  expect(new Set(client.asked.map((line) => line.split(" ")[1]))).toEqual(new Set(["a"]))
  client.locks.delete("a")
  expect(await waiting).toEqual(["a", "b"])
  expect(client.locks.size).toBe(0)
})

it("hands back what it took when a later key cannot be had in time", async () => {
  const client = redis()
  client.locks.set("b", "someone else")
  const job = jest.fn()
  // The storefront's 409 depends on this text (lib/data-requests/routes.ts).
  await expect(lockOn(client).execute(["a", "b"], job, { timeout: 1 })).rejects.toThrow("Timed-out acquiring lock.")
  await new Promise((resolve) => setTimeout(resolve, 1100)) // the pause before the last question can still be running
  expect([...client.locks]).toEqual([["b", "someone else"]])
  expect(job).not.toHaveBeenCalled()
})

it("leaves a plain acquire as Medusa made it: keys the caller may hold already are not handed back", async () => {
  const client = redis()
  client.locks.set("b", "someone else")
  await expect(lockOn(client).acquire(["a", "b"], { ownerId: "workflow" })).rejects.toThrow('Failed to acquire lock for key "b"')
  expect(client.locks.get("a")).toBe("workflow")
})

it("is the lock the store runs on, with Medusa's own connection to Redis", () => {
  const config = readFileSync(join(__dirname, "../../../../medusa-config.ts"), "utf8")
  expect(config).toMatch(/key: Modules\.LOCKING,[\s\S]{0,200}resolve: "\.\/src\/modules\/ordered-locking"/)
  expect(config).not.toContain('resolve: "@medusajs/medusa/locking-redis"')
  const medusa = require("@medusajs/medusa/locking-redis").default
  expect(provider).toEqual({ module: Modules.LOCKING, services: [OrderedLockingProvider], loaders: medusa.loaders })
  expect((OrderedLockingProvider as unknown as { identifier: string }).identifier).toBe("locking-redis")
})
