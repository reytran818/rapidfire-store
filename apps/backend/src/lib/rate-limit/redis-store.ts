import Redis from "ioredis"
import type { RateLimitStore, TakeResult } from "./store"

type RedisClient = Pick<Redis, "eval" | "get" | "set">

// Admission, increment and expiry are one atomic operation. Rejected hits never
// spend weight or extend the window. Repair legacy keys missing a TTL as well.
export const TAKE_SCRIPT = `
local ttl = redis.call('PTTL', KEYS[1])
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
if ttl < 0 then ttl = tonumber(ARGV[1]) end
local allowed = 0
if count + tonumber(ARGV[3]) <= tonumber(ARGV[2]) then
  count = count + tonumber(ARGV[3])
  allowed = 1
end
redis.call('SET', KEYS[1], count, 'PX', math.max(1, ttl))
return {allowed, count, ttl}
`

const MEMBERS_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', '(' .. (now - tonumber(ARGV[1])))
if redis.call('EXISTS', KEYS[1]) == 1 and redis.call('PTTL', KEYS[1]) < 0 then
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[1]) + 1)
end
return redis.call('ZRANGE', KEYS[1], 0, -1)
`
const RECORD_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', '(' .. (now - tonumber(ARGV[1])))
redis.call('ZADD', KEYS[1], now, ARGV[2])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[1]) + 1)
return 1
`

/** One lazy connection per process, bounded waits, no offline queue or per-request retries. */
export class RedisRateLimitStore implements RateLimitStore {
  private connecting?: Promise<RedisClient>
  private downUntil = 0
  constructor(private readonly source: string | (() => Promise<RedisClient>)) {}

  private async client(): Promise<RedisClient> {
    if (!this.connecting) {
      this.connecting = (async () => {
        if (typeof this.source === "function") return this.source()
        const client = new Redis(this.source, {
          lazyConnect: true,
          connectTimeout: 500,
          commandTimeout: 250,
          maxRetriesPerRequest: 0,
          enableOfflineQueue: false,
          retryStrategy: () => 30_000,
        })
        client.on("error", () => undefined)
        try {
          await client.connect()
          return client
        } catch {
          // Keep this client so reconnects reuse it rather than leak sockets.
          return client
        }
      })().catch((error) => {
        // A rejected factory has no reconnecting client to retain.
        this.connecting = undefined
        throw error
      })
    }
    return this.connecting
  }

  private async run<T>(operation: (client: RedisClient) => Promise<T>): Promise<T> {
    // Cooldown refusals must not postpone the next attempt to reach Redis.
    if (Date.now() < this.downUntil) throw new Error("rate limit store unavailable")
    try {
      return await operation(await this.client())
    } catch {
      this.downUntil = Date.now() + 30_000
      throw new Error("rate limit store unavailable")
    }
  }

  take(key: string, windowMs: number, max: number, weight: number): Promise<TakeResult> {
    return this.run(async (client) => {
      const result = await client.eval(TAKE_SCRIPT, 1, key, windowMs, max, weight) as number[]
      if (!Array.isArray(result) || result.length !== 3 || result.some((n) => !Number.isFinite(n))) {
        throw new Error("invalid rate limit result")
      }
      return { allowed: result[0] === 1, count: result[1], retryAfterMs: result[0] === 1 ? 0 : result[2] }
    })
  }

  get(key: string): Promise<string | null> {
    return this.run((client) => client.get(key))
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    await this.run((client) => client.set(key, value, "PX", ttlMs))
  }

  members(key: string, windowMs: number): Promise<string[]> {
    return this.run(async (client) => await client.eval(MEMBERS_SCRIPT, 1, key, windowMs) as string[])
  }

  async record(key: string, member: string, windowMs: number): Promise<void> {
    await this.run((client) => client.eval(RECORD_SCRIPT, 1, key, windowMs, member))
  }
}
